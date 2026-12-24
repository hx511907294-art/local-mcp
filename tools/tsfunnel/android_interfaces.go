package main

import (
	"encoding/json"
	"net"
	"net/netip"
	"strings"
	"time"

	"tailscale.com/net/netmon"
)

type androidInterfaceSpec struct {
	Name         string   `json:"name"`
	Index        int      `json:"index"`
	MTU          int      `json:"mtu"`
	Up           bool     `json:"up"`
	Loopback     bool     `json:"loopback"`
	Broadcast    bool     `json:"broadcast"`
	Multicast    bool     `json:"multicast"`
	PointToPoint bool     `json:"pointToPoint"`
	Addrs        []string `json:"addrs"`
}

func parseAndroidAddr(raw string) net.Addr {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	if pfx, err := netip.ParsePrefix(s); err == nil {
		addr := pfx.Addr().Unmap()
		bits := addr.BitLen()
		pfxBits := pfx.Bits()
		if pfx.Addr().Is4In6() && pfxBits >= 96 {
			pfxBits -= 96
		}
		if pfxBits < 0 {
			pfxBits = 0
		}
		if pfxBits > bits {
			pfxBits = bits
		}
		return &net.IPNet{
			IP:   addr.AsSlice(),
			Mask: net.CIDRMask(pfxBits, bits),
		}
	}
	if addr, err := netip.ParseAddr(s); err == nil {
		addr = addr.Unmap()
		bits := addr.BitLen()
		return &net.IPNet{
			IP:   addr.AsSlice(),
			Mask: net.CIDRMask(bits, bits),
		}
	}
	return nil
}

func parseAndroidInterfacesJSON(raw string) ([]netmon.Interface, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	var specs []androidInterfaceSpec
	if err := json.Unmarshal([]byte(trimmed), &specs); err != nil {
		return nil, err
	}
	out := make([]netmon.Interface, 0, len(specs))
	nextIdx := 1
	for _, spec := range specs {
		name := strings.TrimSpace(spec.Name)
		if name == "" {
			continue
		}
		idx := spec.Index
		if idx <= 0 {
			idx = nextIdx
		}
		if idx >= nextIdx {
			nextIdx = idx + 1
		}
		mtu := spec.MTU
		if mtu <= 0 {
			if spec.Loopback {
				mtu = 65536
			} else {
				mtu = 1500
			}
		}
		var flags net.Flags
		if spec.Up {
			flags |= net.FlagUp | net.FlagRunning
		}
		if spec.Loopback {
			flags |= net.FlagLoopback
		}
		if spec.Broadcast {
			flags |= net.FlagBroadcast
		}
		if spec.Multicast {
			flags |= net.FlagMulticast
		}
		if spec.PointToPoint {
			flags |= net.FlagPointToPoint
		}
		// Always set a non-nil AltAddrs slice so netmon.Interface.Addrs()
		// never falls back to net.Interface.Addrs() (which uses netlinkrib).
		addrs := make([]net.Addr, 0, len(spec.Addrs))
		for _, a := range spec.Addrs {
			if parsed := parseAndroidAddr(a); parsed != nil {
				addrs = append(addrs, parsed)
			}
		}
		out = append(out, netmon.Interface{
			Interface: &net.Interface{
				Index: idx,
				MTU:   mtu,
				Name:  name,
				Flags: flags,
			},
			AltAddrs: addrs,
		})
	}
	return out, nil
}

func loopbackFallbackInterfaces() []netmon.Interface {
	return []netmon.Interface{{
		Interface: &net.Interface{
			Index: 1,
			MTU:   65536,
			Name:  "lo",
			Flags: net.FlagUp | net.FlagLoopback | net.FlagRunning,
		},
		AltAddrs: []net.Addr{
			&net.IPNet{IP: net.IPv4(127, 0, 0, 1).To4(), Mask: net.CIDRMask(8, 32)},
			&net.IPNet{IP: net.ParseIP("::1"), Mask: net.CIDRMask(128, 128)},
		},
	}}
}

func probeOutboundIP(network, addr string) (netip.Addr, bool) {
	d := net.Dialer{Timeout: 2 * time.Second}
	c, err := d.Dial(network, addr)
	if err != nil {
		return netip.Addr{}, false
	}
	defer c.Close()
	ua, ok := c.LocalAddr().(*net.UDPAddr)
	if !ok {
		return netip.Addr{}, false
	}
	ip, ok := netip.AddrFromSlice(ua.IP)
	if !ok {
		return netip.Addr{}, false
	}
	ip = ip.Unmap()
	if ip.IsLoopback() || ip.IsUnspecified() {
		return netip.Addr{}, false
	}
	return ip, true
}

func findInterfaceOwningIP(ifaces []netmon.Interface, target netip.Addr) string {
	target = target.Unmap()
	for _, iface := range ifaces {
		if iface.Interface == nil || !iface.IsUp() || iface.IsLoopback() {
			continue
		}
		for _, a := range iface.AltAddrs {
			ipn, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip, ok := netip.AddrFromSlice(ipn.IP)
			if ok && ip.Unmap() == target {
				return iface.Name
			}
		}
	}
	return ""
}

func hasUsableNonLoopbackInterface(ifaces []netmon.Interface) bool {
	for _, iface := range ifaces {
		if iface.Interface != nil && iface.IsUp() && !iface.IsLoopback() && len(iface.AltAddrs) > 0 {
			return true
		}
	}
	return false
}

func ensureLoopbackPresent(ifaces []netmon.Interface) []netmon.Interface {
	for _, iface := range ifaces {
		if iface.Interface != nil && iface.IsLoopback() {
			return ifaces
		}
	}
	return append(loopbackFallbackInterfaces(), ifaces...)
}

// selectAndroidInterfaces avoids Go's net.Interfaces() / NETLINK_ROUTE call
// on Android API 30+ by preferring the Java-supplied snapshot when it still
// matches the kernel's live outbound route, falling back to a dynamic UDP
// route probe after Wi-Fi/cellular handoffs, and finally returning loopback.
func selectAndroidInterfaces(rawJSON string, probe func(network, addr string) (netip.Addr, bool)) ([]netmon.Interface, string) {
	parsed, parseErr := parseAndroidInterfacesJSON(rawJSON)
	if parseErr != nil {
		parsed = nil
	}

	var probedIPs []netip.Addr
	if probe != nil {
		if ip4, ok := probe("udp4", "8.8.8.8:53"); ok && ip4.IsValid() && !ip4.IsLoopback() && !ip4.IsUnspecified() {
			probedIPs = append(probedIPs, ip4.Unmap())
		}
		if ip6, ok := probe("udp6", "[2001:4860:4860::8888]:53"); ok && ip6.IsValid() && !ip6.IsLoopback() && !ip6.IsUnspecified() {
			probedIPs = append(probedIPs, ip6.Unmap())
		}
	}

	if hasUsableNonLoopbackInterface(parsed) {
		if len(probedIPs) == 0 {
			return ensureLoopbackPresent(parsed), ""
		}
		for _, ip := range probedIPs {
			if owner := findInterfaceOwningIP(parsed, ip); owner != "" {
				return ensureLoopbackPresent(parsed), owner
			}
		}
	}

	if len(probedIPs) > 0 {
		addrs := make([]net.Addr, 0, len(probedIPs))
		for _, ip := range probedIPs {
			addrs = append(addrs, &net.IPNet{IP: ip.AsSlice(), Mask: net.CIDRMask(ip.BitLen(), ip.BitLen())})
		}
		out := append(loopbackFallbackInterfaces(), netmon.Interface{
			Interface: &net.Interface{
				Index: 2,
				MTU:   1500,
				Name:  "android",
				Flags: net.FlagUp | net.FlagRunning,
			},
			AltAddrs: addrs,
		})
		return out, "android"
	}

	if len(parsed) > 0 {
		return ensureLoopbackPresent(parsed), ""
	}
	return loopbackFallbackInterfaces(), ""
}
