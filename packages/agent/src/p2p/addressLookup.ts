// Firm reason: 6 (Approved packages/agent TypeScript module — private Brain-only MemoryLookup & AddrFilter, #14443 Wave P3)
import type { P2pEndpointAddr } from "@openagentsinc/shared/p2p-endpoint.ts"

export type P2pAddrFilter = "all" | "relay_only" | "direct_only"

export interface AddressLookup {
  readonly publish: (addr: P2pEndpointAddr) => void
  readonly resolve: (endpointIdHex: string, filter?: P2pAddrFilter) => P2pEndpointAddr | null
  readonly remove: (endpointIdHex: string) => void
  readonly list: () => ReadonlyArray<P2pEndpointAddr>
}

export const applyAddrFilter = (
  addr: P2pEndpointAddr,
  filter: P2pAddrFilter = "all"
): P2pEndpointAddr => {
  if (filter === "all") return addr
  if (filter === "relay_only") {
    return {
      ...addr,
      addrs: addr.addrs.filter((a) => a.kind === "relay")
    }
  }
  return {
    ...addr,
    addrs: addr.addrs.filter((a) => a.kind !== "relay")
  }
}

/**
 * Private in-memory AddressLookup owned exclusively by the Brain coordinator.
 * Sandboxes never publish to public DNS or Mainline DHT — EndpointAddrs stay strictly
 * within Brain memory and are only handed to mutually authorized peers.
 */
export class MemoryAddressLookup implements AddressLookup {
  private readonly entries = new Map<string, P2pEndpointAddr>()

  publish(addr: P2pEndpointAddr): void {
    this.entries.set(addr.endpointIdHex.toLowerCase(), addr)
  }

  resolve(endpointIdHex: string, filter: P2pAddrFilter = "all"): P2pEndpointAddr | null {
    const found = this.entries.get(endpointIdHex.toLowerCase())
    if (!found) return null
    return applyAddrFilter(found, filter)
  }

  remove(endpointIdHex: string): void {
    this.entries.delete(endpointIdHex.toLowerCase())
  }

  list(): ReadonlyArray<P2pEndpointAddr> {
    return [...this.entries.values()]
  }
}
