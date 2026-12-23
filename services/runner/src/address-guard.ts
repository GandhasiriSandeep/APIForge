import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

/** Loopback, private, link-local (cloud metadata), carrier NAT, multicast and reserved ranges. */
const NON_PUBLIC = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.168.0.0/16", "198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4",
  "::/128", "::1/128", "64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "fc00::/7", "fe80::/10", "ff00::/8",
];

export class BlockedAddressError extends Error {}

export type AddressGuard = {
  isAllowed(ip: string): boolean;
  /** Throws for a blocked IP literal. Host names are checked by `lookup` instead. */
  checkHost(hostname: string): void;
  /**
   * DNS lookup that only yields allowed addresses. The connection uses the very
   * address checked here, so a name cannot resolve differently a moment later.
   */
  lookup: LookupFunction;
};

/** Stops people from using the runner to reach our own network. `openCidrs` are exceptions. */
export function createAddressGuard(openCidrs: string[]): AddressGuard {
  const blocked = toBlockList(NON_PUBLIC);
  const open = toBlockList(openCidrs);

  function isAllowed(ip: string) {
    const family = isIP(ip) === 6 ? "ipv6" : "ipv4";
    return open.check(ip, family) || !blocked.check(ip, family);
  }

  return {
    isAllowed,
    checkHost(hostname) {
      const ip = hostname.replace(/^\[|\]$/g, "");
      if (isIP(ip) && !isAllowed(ip)) throw new BlockedAddressError(ip);
    },
    lookup(hostname, options, callback) {
      lookup(hostname, { ...options, all: true }, (err, found) => {
        if (err) return callback(err, "");
        const addresses = found.filter((a) => isAllowed(a.address));
        const first = addresses[0];
        if (!first) return callback(new BlockedAddressError(hostname), "");
        if (options.all) callback(null, addresses);
        else callback(null, first.address, first.family);
      });
    },
  };
}

function toBlockList(cidrs: string[]) {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address = "", prefix = ""] = cidr.split("/");
    if (!isIP(address) || !/^\d+$/.test(prefix)) throw new Error(`"${cidr}" is not an address range such as 10.20.0.0/16`);
    list.addSubnet(address, Number(prefix), isIP(address) === 6 ? "ipv6" : "ipv4");
  }
  return list;
}
