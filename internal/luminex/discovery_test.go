package luminex

import (
	"errors"
	"net"
	"strings"
	"testing"
	"time"
)

// The reader goroutine closing done must end the re-query loop at once,
// not leave it spinning on the closed channel until the deadline.
func TestRequeryStopsWhenReaderExits(t *testing.T) {
	done := make(chan struct{})
	close(done)
	sends := 0
	start := time.Now()
	requeryUntil(done, time.Now().Add(2*time.Second), time.Millisecond, func() { sends++ })
	if took := time.Since(start); took > 500*time.Millisecond {
		t.Fatalf("loop ran %v after the reader had exited", took)
	}
	if sends > 1 {
		t.Errorf("sent %d queries after the reader had exited", sends)
	}
}

func TestRequeryRunsToDeadline(t *testing.T) {
	done := make(chan struct{})
	sends := 0
	start := time.Now()
	requeryUntil(done, time.Now().Add(120*time.Millisecond), 20*time.Millisecond, func() { sends++ })
	if took := time.Since(start); took < 100*time.Millisecond || took > time.Second {
		t.Fatalf("loop ran %v, wanted about 120ms", took)
	}
	if sends < 2 {
		t.Errorf("only %d re-queries before the deadline", sends)
	}
}

func TestLostInterfaces(t *testing.T) {
	en0 := Iface{Name: "en0", Address: "100.105.182.186", Prefix: 21}
	lan := Iface{Name: "en11", Address: "192.168.100.56", Prefix: 16}
	alias := Iface{Name: "en11", Address: "2.99.99.99", Prefix: 8}
	good := []Iface{en0, lan, alias}
	if lost := LostInterfaces(good, good); len(lost) != 0 {
		t.Fatalf("nothing changed, got %+v", lost)
	}
	lost := LostInterfaces(good, []Iface{en0}) // cable out: en11 lost both addresses
	if len(lost) != 2 || lost[0].Address != "192.168.100.56" || lost[1].Address != "2.99.99.99" {
		t.Fatalf("expected both en11 addresses, got %+v", lost)
	}
	if lost := LostInterfaces(nil, []Iface{en0}); len(lost) != 0 {
		t.Fatalf("no history, got %+v", lost)
	}
}

func TestWatchInterfacesReportsAddedAndRemoved(t *testing.T) {
	a := Iface{Name: "en0", Address: "192.168.1.250", Prefix: 16}
	b := Iface{Name: "en7", Address: "2.0.0.250", Prefix: 8}
	reads := [][]Iface{{a}, {a}, {a, b}, {b}}
	n := 0
	stop := make(chan struct{})
	type change struct{ added, removed string }
	var got []change
	WatchInterfaces(stop, func() []Iface {
		cur := reads[n]
		if n < len(reads)-1 {
			n++
		} else {
			select {
			case <-stop:
			default:
				close(stop)
			}
		}
		return cur
	}, time.Millisecond, func(added, removed []Iface) {
		got = append(got, change{DescribeInterfaces(added), DescribeInterfaces(removed)})
	})
	want := []change{{"en7 2.0.0.250/8", ""}, {"", "en0 192.168.1.250/16"}}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("got %v, want %v", got, want)
	}
}

// A computer with no default route (a Pi on a show network with no gateway)
// cannot join the mDNS group on "any" interface: Linux answers "no such
// device". listenMulticastOn then joins on each interface in turn until one takes.
func TestListenMDNSFallsBackToEachInterface(t *testing.T) {
	ifis := []net.Interface{{Index: 2, Name: "wlan0"}, {Index: 3, Name: "eth0"}}
	var tried []string
	defer func(orig func(string, *net.Interface, *net.UDPAddr) (*net.UDPConn, error)) { listenMulticast = orig }(listenMulticast)
	listenMulticast = func(_ string, ifi *net.Interface, _ *net.UDPAddr) (*net.UDPConn, error) {
		name := "default"
		if ifi != nil {
			name = ifi.Name
		}
		tried = append(tried, name)
		if name != "eth0" {
			return nil, errors.New("setsockopt: no such device")
		}
		return net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	}
	conn, err := listenMulticastOn(ifis, mdnsGroup)
	if err != nil {
		t.Fatalf("listenMulticastOn: %v", err)
	}
	conn.Close()
	if got := strings.Join(tried, ","); got != "default,wlan0,eth0" {
		t.Errorf("tried %s, want default,wlan0,eth0", got)
	}
}

func TestListenMDNSDefaultFirstAndError(t *testing.T) {
	defer func(orig func(string, *net.Interface, *net.UDPAddr) (*net.UDPConn, error)) { listenMulticast = orig }(listenMulticast)
	calls := 0
	listenMulticast = func(_ string, ifi *net.Interface, _ *net.UDPAddr) (*net.UDPConn, error) {
		calls++
		if ifi == nil {
			return net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
		}
		t.Errorf("tried %s after the default join worked", ifi.Name)
		return nil, errors.New("unexpected")
	}
	conn, err := listenMulticastOn([]net.Interface{{Index: 3, Name: "eth0"}}, mdnsGroup)
	if err != nil || calls != 1 {
		t.Fatalf("default join: err %v, %d calls", err, calls)
	}
	conn.Close()

	// Every join fails: the error is the default join's, which says what is
	// wrong (no route), not the last interface's.
	listenMulticast = func(_ string, ifi *net.Interface, _ *net.UDPAddr) (*net.UDPConn, error) {
		if ifi == nil {
			return nil, errors.New("setsockopt: no such device")
		}
		return nil, errors.New("address in use")
	}
	_, err = listenMulticastOn([]net.Interface{{Index: 3, Name: "eth0"}}, mdnsGroup)
	if err == nil || err.Error() != "setsockopt: no such device" {
		t.Errorf("got %v", err)
	}
}

func TestNoBrowseErrorNamesBonjourOnlyWhereItExists(t *testing.T) {
	base := errors.New("cannot bind UDP 5353: x")
	if msg := noBrowseError(base, "linux").Error(); strings.Contains(msg, "Bonjour") || !strings.HasPrefix(msg, base.Error()) {
		t.Errorf("linux: %s", msg)
	}
	for _, goos := range []string{"darwin", "windows"} {
		if msg := noBrowseError(base, goos).Error(); !strings.Contains(msg, "install Bonjour") {
			t.Errorf("%s: %s", goos, msg)
		}
	}
}
