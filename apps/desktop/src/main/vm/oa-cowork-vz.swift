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
      userInfo: [NSLocalizedDescriptionKey: "Missing required --kernel, --rootfs, or --mount-dir arguments."]
    )
  }
  return cfg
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
  config.cpuCount = min(max(cli.cpuCount, VZVirtualMachineConfiguration.minimumAllowedCPUCount), VZVirtualMachineConfiguration.maximumAllowedCPUCount)
  let requestedBytes = cli.memoryMiB * 1024 * 1024
  config.memorySize = min(max(requestedBytes, VZVirtualMachineConfiguration.minimumAllowedMemorySize), VZVirtualMachineConfiguration.maximumAllowedMemorySize)

  let bootloader = VZLinuxBootLoader(kernelURL: URL(fileURLWithPath: cli.kernelPath))
  if let initrd = cli.initrdPath, !initrd.isEmpty {
    bootloader.initialRamdiskURL = URL(fileURLWithPath: initrd)
  }
  bootloader.commandLine = "console=hvc0 root=/dev/vda rw quiet oa_mount_tag=\(cli.mountTag) oa_vsock_port=\(cli.vsockPort)"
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
  static func main() {
    do {
      let cli = try parseArgs()
      let vmConfig = try buildVmConfiguration(cli)
      let delegate = CoworkVmDelegate()
      let vm = VZVirtualMachine(configuration: vmConfig)
      vm.delegate = delegate

      signal(SIGTERM) { _ in exit(0) }
      signal(SIGINT) { _ in exit(0) }

      DispatchQueue.main.async {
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
