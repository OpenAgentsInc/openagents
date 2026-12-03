// Firm reason: 6 (Apple Virtualization.framework Swift SDK has no C API)
import Darwin
import Foundation
import Virtualization

struct CliConfig {
  var kernelPath: String = ""
  var initrdPath: String? = nil
  var rootfsPath: String = ""
  var sessionDiskPath: String? = nil
  var mountDir: String = ""
  var mountTag: String = "oa_workspace"
  var vsockPort: UInt32 = 10420
  var unixSocketPath: String = ""
  var egressVsockPort: UInt32 = 10421
  var egressUnixSocketPath: String = ""
  var cpuCount: Int = 2
  var memoryMiB: UInt64 = 2048
}

func parseArgs() throws -> CliConfig {
  var cfg = CliConfig()
  let args = Array(CommandLine.arguments.dropFirst())
  var idx = 0
  while idx < args.count {
    let flag = args[idx]
    let next = idx + 1 < args.count ? args[idx + 1] : ""
    switch flag {
    case "--kernel":
      cfg.kernelPath = next
      idx += 2
    case "--initrd":
      cfg.initrdPath = next
      idx += 2
    case "--rootfs":
      cfg.rootfsPath = next
      idx += 2
    case "--session-disk":
      cfg.sessionDiskPath = next
      idx += 2
    case "--mount-dir":
      cfg.mountDir = next
      idx += 2
    case "--mount-tag":
      cfg.mountTag = next
      idx += 2
    case "--vsock-port":
      cfg.vsockPort = UInt32(next) ?? 10420
      idx += 2
    case "--unix-socket":
      cfg.unixSocketPath = next
      idx += 2
    case "--egress-vsock-port":
      cfg.egressVsockPort = UInt32(next) ?? 10421
      idx += 2
    case "--egress-unix-socket":
      cfg.egressUnixSocketPath = next
      idx += 2
    case "--cpus":
      cfg.cpuCount = max(1, Int(next) ?? 2)
      idx += 2
    case "--memory-mib":
      cfg.memoryMiB = max(512, UInt64(next) ?? 2048)
      idx += 2
    default:
      idx += 1
    }
  }
  guard !cfg.kernelPath.isEmpty, !cfg.rootfsPath.isEmpty, !cfg.mountDir.isEmpty else {
    throw NSError(
      domain: "OpenAgentsCoworkVZ",
      code: 2,
      userInfo: [
        NSLocalizedDescriptionKey: "Missing required --kernel, --rootfs, or --mount-dir arguments."
      ]
    )
  }
  return cfg
}

private func writeAllBytes(_ fd: Int32, _ ptr: UnsafeRawPointer, _ count: Int) -> Bool {
  var offset = 0
  while offset < count {
    let n = Darwin.write(fd, ptr.advanced(by: offset), count - offset)
    if n < 0 {
      if errno == EINTR { continue }
      if errno == EAGAIN {
        usleep(1_000)
        continue
      }
      return false
    }
    if n == 0 { return false }
    offset += n
  }
  return true
}

private func pumpHalfDuplex(srcFd: Int32, dstFd: Int32) {
  var buf = [UInt8](repeating: 0, count: 65_536)
  while true {
    let n = buf.withUnsafeMutableBytes { rawBuf -> Int in
      guard let base = rawBuf.baseAddress else { return -1 }
      return Darwin.read(srcFd, base, rawBuf.count)
    }
    if n < 0 {
      if errno == EINTR { continue }
      if errno == EAGAIN {
        usleep(1_000)
        continue
      }
      break
    }
    if n == 0 {
      break
    }
    let ok = buf.withUnsafeBytes { rawBuf -> Bool in
      guard let base = rawBuf.baseAddress else { return false }
      return writeAllBytes(dstFd, base, n)
    }
    if !ok {
      break
    }
  }
  _ = Darwin.shutdown(dstFd, SHUT_WR)
}

private func makeUnixAddr(_ path: String) -> sockaddr_un? {
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let utf8 = Array(path.utf8CString)
  let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
  guard utf8.count <= maxLen else {
    fputs("oa-cowork-vz: unix socket path exceeds sun_path limit (\(utf8.count) > \(maxLen)): \(path)\n", stderr)
    return nil
  }
  withUnsafeMutableBytes(of: &addr.sun_path) { rawBuf in
    for i in 0..<utf8.count {
      rawBuf[i] = UInt8(bitPattern: utf8[i])
    }
  }
  return addr
}

private func bindUnixListenSocket(_ path: String) -> Int32 {
  unlink(path)
  guard var addr = makeUnixAddr(path) else { return -1 }
  let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
  if fd < 0 { return -1 }
  let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
  let bindRes = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
      Darwin.bind(fd, saPtr, addrLen)
    }
  }
  if bindRes != 0 || Darwin.listen(fd, 8) != 0 {
    Darwin.close(fd)
    return -1
  }
  return fd
}

private func connectUnixClientSocket(_ path: String) -> Int32 {
  guard var addr = makeUnixAddr(path) else { return -1 }
  let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
  if fd < 0 { return -1 }
  let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
  let res = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
      Darwin.connect(fd, saPtr, addrLen)
    }
  }
  if res != 0 {
    Darwin.close(fd)
    return -1
  }
  return fd
}

private func bridgeFileDescriptors(
  fdA: Int32,
  fdB: Int32,
  retainedConnection: VZVirtioSocketConnection,
  onComplete: (() -> Void)? = nil
) {
  let group = DispatchGroup()
  group.enter()
  DispatchQueue.global(qos: .userInitiated).async {
    pumpHalfDuplex(srcFd: fdA, dstFd: fdB)
    group.leave()
  }
  group.enter()
  DispatchQueue.global(qos: .userInitiated).async {
    pumpHalfDuplex(srcFd: fdB, dstFd: fdA)
    group.leave()
  }
  group.notify(queue: DispatchQueue.main) {
    _ = retainedConnection.fileDescriptor
    Darwin.close(fdA)
    Darwin.close(fdB)
    onComplete?()
  }
}

final class ToolVsockListenerDelegate: NSObject, VZVirtioSocketListenerDelegate {
  private let unixSocketPath: String
  private var listenFd: Int32 = -1
  private var activeConnections: [ObjectIdentifier: VZVirtioSocketConnection] = [:]

  init(unixSocketPath: String) {
    self.unixSocketPath = unixSocketPath
    super.init()
  }

  func listener(
    _ listener: VZVirtioSocketListener,
    shouldAcceptNewConnection connection: VZVirtioSocketConnection,
    from socketDevice: VZVirtioSocketDevice
  ) -> Bool {
    guard !unixSocketPath.isEmpty else { return false }
    let rawVsockFd = connection.fileDescriptor
    guard rawVsockFd >= 0 else { return false }
    let vsockDupFd = Darwin.dup(rawVsockFd)
    guard vsockDupFd >= 0 else { return false }

    if listenFd < 0 {
      listenFd = bindUnixListenSocket(unixSocketPath)
      if listenFd < 0 {
        fputs("oa-cowork-vz: failed to bind unix tool socket at \(unixSocketPath)\n", stderr)
        Darwin.close(vsockDupFd)
        return false
      }
      fputs("oa-cowork-vz: guest vsock tool agent connected; unix bridge ready\n", stderr)
    }

    let connKey = ObjectIdentifier(connection)
    activeConnections[connKey] = connection
    let serverFd = listenFd

    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let clientFd = Darwin.accept(serverFd, nil, nil)
      if clientFd < 0 {
        Darwin.close(vsockDupFd)
        DispatchQueue.main.async {
          self?.activeConnections.removeValue(forKey: connKey)
        }
        return
      }
      bridgeFileDescriptors(fdA: clientFd, fdB: vsockDupFd, retainedConnection: connection) {
        self?.activeConnections.removeValue(forKey: connKey)
      }
    }
    return true
  }
}

final class EgressVsockListenerDelegate: NSObject, VZVirtioSocketListenerDelegate {
  private let egressUnixSocketPath: String
  private var activeConnections: [ObjectIdentifier: VZVirtioSocketConnection] = [:]

  init(egressUnixSocketPath: String) {
    self.egressUnixSocketPath = egressUnixSocketPath
    super.init()
  }

  func listener(
    _ listener: VZVirtioSocketListener,
    shouldAcceptNewConnection connection: VZVirtioSocketConnection,
    from socketDevice: VZVirtioSocketDevice
  ) -> Bool {
    guard !egressUnixSocketPath.isEmpty else { return false }
    let rawVsockFd = connection.fileDescriptor
    guard rawVsockFd >= 0 else { return false }
    let vsockDupFd = Darwin.dup(rawVsockFd)
    guard vsockDupFd >= 0 else { return false }

    let hostUnixFd = connectUnixClientSocket(egressUnixSocketPath)
    if hostUnixFd < 0 {
      Darwin.close(vsockDupFd)
      return false
    }

    let connKey = ObjectIdentifier(connection)
    activeConnections[connKey] = connection
    bridgeFileDescriptors(fdA: hostUnixFd, fdB: vsockDupFd, retainedConnection: connection) { [weak self] in
      self?.activeConnections.removeValue(forKey: connKey)
    }
    return true
  }
}

final class CoworkVmDelegate: NSObject, VZVirtualMachineDelegate {
  func guestDidStop(_ virtualMachine: VZVirtualMachine) {
    exit(0)
  }

  func virtualMachine(_ virtualMachine: VZVirtualMachine, didStopWithError error: Error) {
    fputs("oa-cowork-vz stopped with error: \(error.localizedDescription)\n", stderr)
    exit(1)
  }
}

func buildVmConfiguration(_ cli: CliConfig) throws -> VZVirtualMachineConfiguration {
  let config = VZVirtualMachineConfiguration()
  config.cpuCount = min(
    max(cli.cpuCount, VZVirtualMachineConfiguration.minimumAllowedCPUCount),
    VZVirtualMachineConfiguration.maximumAllowedCPUCount
  )
  let requestedBytes = cli.memoryMiB * 1024 * 1024
  config.memorySize = min(
    max(requestedBytes, VZVirtualMachineConfiguration.minimumAllowedMemorySize),
    VZVirtualMachineConfiguration.maximumAllowedMemorySize
  )

  let bootloader = VZLinuxBootLoader(kernelURL: URL(fileURLWithPath: cli.kernelPath))
  if let initrd = cli.initrdPath, !initrd.isEmpty {
    bootloader.initialRamdiskURL = URL(fileURLWithPath: initrd)
    bootloader.commandLine =
      "console=hvc0 rdinit=/init quiet oa_mount_tag=\(cli.mountTag) oa_vsock_port=\(cli.vsockPort) oa_egress_port=\(cli.egressVsockPort)"
  } else {
    bootloader.commandLine =
      "console=hvc0 root=/dev/vda rw quiet oa_mount_tag=\(cli.mountTag) oa_vsock_port=\(cli.vsockPort) oa_egress_port=\(cli.egressVsockPort)"
  }
  config.bootLoader = bootloader

  let serial = VZVirtioConsoleDeviceSerialPortConfiguration()
  serial.attachment = VZFileHandleSerialPortAttachment(
    fileHandleForReading: FileHandle.nullDevice,
    fileHandleForWriting: FileHandle.standardError
  )
  config.serialPorts = [serial]
  config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]

  var storageDevices: [VZStorageDeviceConfiguration] = []
  let rootAttachment = try VZDiskImageStorageDeviceAttachment(
    url: URL(fileURLWithPath: cli.rootfsPath),
    readOnly: false
  )
  storageDevices.append(VZVirtioBlockDeviceConfiguration(attachment: rootAttachment))

  if let scratch = cli.sessionDiskPath, !scratch.isEmpty {
    let scratchAttachment = try VZDiskImageStorageDeviceAttachment(
      url: URL(fileURLWithPath: scratch),
      readOnly: false
    )
    storageDevices.append(VZVirtioBlockDeviceConfiguration(attachment: scratchAttachment))
  }
  config.storageDevices = storageDevices

  let shareDir = VZSharedDirectory(url: URL(fileURLWithPath: cli.mountDir), readOnly: false)
  let singleShare = VZSingleDirectoryShare(directory: shareDir)
  let fsDevice = VZVirtioFileSystemDeviceConfiguration(tag: cli.mountTag)
  fsDevice.share = singleShare
  config.directorySharingDevices = [fsDevice]

  // Unprivileged user-space communication & networking over VirtioSocket (`vsock`),
  // requiring zero root `vmnet` entitlement.
  config.socketDevices = [VZVirtioSocketDeviceConfiguration()]

  try config.validate()
  return config
}

@main
struct OpenAgentsCoworkVzMain {
  static var retainedVm: VZVirtualMachine?
  static var retainedDelegate: CoworkVmDelegate?
  static var retainedToolListener: VZVirtioSocketListener?
  static var retainedToolDelegate: ToolVsockListenerDelegate?
  static var retainedEgressListener: VZVirtioSocketListener?
  static var retainedEgressDelegate: EgressVsockListenerDelegate?

  static func main() {
    signal(SIGPIPE, SIG_IGN)
    do {
      let cli = try parseArgs()
      let vmConfig = try buildVmConfiguration(cli)
      let delegate = CoworkVmDelegate()
      let vm = VZVirtualMachine(configuration: vmConfig)
      vm.delegate = delegate

      retainedVm = vm
      retainedDelegate = delegate

      signal(SIGTERM) { _ in exit(0) }
      signal(SIGINT) { _ in exit(0) }

      DispatchQueue.main.async {
        if let socketDevice = vm.socketDevices.first as? VZVirtioSocketDevice {
          if !cli.unixSocketPath.isEmpty {
            let toolDelegate = ToolVsockListenerDelegate(unixSocketPath: cli.unixSocketPath)
            let toolListener = VZVirtioSocketListener()
            toolListener.delegate = toolDelegate
            socketDevice.setSocketListener(toolListener, forPort: cli.vsockPort)
            retainedToolDelegate = toolDelegate
            retainedToolListener = toolListener
          }
          if !cli.egressUnixSocketPath.isEmpty {
            let egressDelegate = EgressVsockListenerDelegate(
              egressUnixSocketPath: cli.egressUnixSocketPath
            )
            let egressListener = VZVirtioSocketListener()
            egressListener.delegate = egressDelegate
            socketDevice.setSocketListener(egressListener, forPort: cli.egressVsockPort)
            retainedEgressDelegate = egressDelegate
            retainedEgressListener = egressListener
          }
        }

        vm.start { result in
          switch result {
          case .success:
            fputs("oa-cowork-vz: guest booted\n", stderr)
          case .failure(let err):
            fputs("oa-cowork-vz: failed to start VM: \(err.localizedDescription)\n", stderr)
            exit(1)
          }
        }
      }
      dispatchMain()
    } catch {
      fputs("oa-cowork-vz configuration error: \(error.localizedDescription)\n", stderr)
      exit(2)
    }
  }
}
