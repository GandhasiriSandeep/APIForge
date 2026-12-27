package main

import (
	"context"
	"net"
	"net/netip"
	"strings"
	"syscall"
	"time"
)

// Loopback, private, link-local (cloud metadata), carrier NAT, multicast and
// reserved ranges. The HTTP runner has the same list.
var nonPublic = mustPrefixes(
	"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
	"192.0.0.0/24", "192.168.0.0/16", "198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4",
	"::/128", "::1/128", "64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "fc00::/7", "fe80::/10", "ff00::/8",
)

// guard stops people from using the runner to reach our own network. The
// ranges in open are exceptions.
type guard struct{ open []netip.Prefix }

type blockedAddressError struct{ address string }

func (e blockedAddressError) Error() string { return e.address + " is on a private network" }

func (g guard) allows(ip netip.Addr) bool {
	ip = ip.Unmap().WithZone("")
	return contains(g.open, ip) || !contains(nonPublic, ip)
}

// dial checks the very address that the connection goes to, after DNS, so a
// name cannot resolve differently a moment later.
func (g guard) dial(ctx context.Context, address string) (net.Conn, error) {
	dialer := net.Dialer{
		Timeout: 10 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			target, err := netip.ParseAddrPort(address)
			if err != nil {
				return err
			}
			if !g.allows(target.Addr()) {
				return blockedAddressError{target.Addr().String()}
			}
			return nil
		},
	}
	return dialer.DialContext(ctx, "tcp", address)
}

func contains(ranges []netip.Prefix, ip netip.Addr) bool {
	for _, r := range ranges {
		if r.Contains(ip) {
			return true
		}
	}
	return false
}

// parsePrefixes reads a comma-separated list such as "10.20.0.0/16, fd00::/8".
func parsePrefixes(list string) ([]netip.Prefix, error) {
	var prefixes []netip.Prefix
	for _, text := range strings.Split(list, ",") {
		if text = strings.TrimSpace(text); text == "" {
			continue
		}
		prefix, err := netip.ParsePrefix(text)
		if err != nil {
			return nil, err
		}
		prefixes = append(prefixes, prefix.Masked())
	}
	return prefixes, nil
}

func mustPrefixes(list ...string) []netip.Prefix {
	prefixes, err := parsePrefixes(strings.Join(list, ","))
	if err != nil {
		panic(err)
	}
	return prefixes
}
