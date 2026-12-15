// Package lntmobile runs Lighting Network Tools inside a tablet app.
//
// gomobile binds this package into an iOS framework (ios/build.sh); an Android
// .aar can come from the same package later. The app calls SetBrowser, then
// Start, and shows the returned address in a web view: every screen is the page
// the desktop build serves (internal/app). Access from other devices stays off:
// on a tablet the tablet is the screen.
package lntmobile

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/app"
	"github.com/technickirl/lighting-network-tools/internal/commission"
	"github.com/technickirl/lighting-network-tools/internal/luminex"
	"github.com/technickirl/lighting-network-tools/internal/sacn"
)

// version is the release this build belongs to, shown in the page's badge.
// Release builds set it with -ldflags "-X .../mobile/lntmobile.version=<tag>",
// as the desktop build sets main.version.
var version = "2.5.3"

// Version returns the release this build belongs to, for the app's own screens.
func Version() string { return version }

var (
	mu      sync.Mutex
	started string
)

// Browser is the app's own Bonjour browser (NWBrowser on iOS), used in place of
// our raw mDNS socket, which iOS blocks for apps without Apple's multicast
// entitlement. Browse looks for _luminex._tcp for millis milliseconds and
// returns a JSON array of {"instance": "...", "port": 0, "txt": {"k": "v"}}.
// Reconfirm asks the system to re-check the record of the service named
// instance and drop it if the device no longer answers (DNSServiceReconfirmRecord
// on iOS): a job calls it when a device stopped answering HTTP but the system's
// cache still lists it.
type Browser interface {
	Browse(millis int) string
	Reconfirm(instance string)
}

// SetBrowser makes b the scan's only way of finding devices. Call it before Start.
func SetBrowser(b Browser) {
	luminex.SetExternalBrowser("the app's own Bonjour browser", func(d time.Duration) ([]luminex.ExternalService, error) {
		return parseBrowse(b.Browse(int(d / time.Millisecond)))
	})
	luminex.SetStaleHook(func(d luminex.Device) {
		if d.Instance != "" {
			luminex.Logf("asking the system to re-check %q (%s): it stopped answering but is still listed", d.Instance, d.IP)
			b.Reconfirm(d.Instance)
		}
	})
}

func parseBrowse(js string) ([]luminex.ExternalService, error) {
	var found []struct {
		Instance string            `json:"instance"`
		Port     int               `json:"port"`
		Txt      map[string]string `json:"txt"`
	}
	if err := json.Unmarshal([]byte(js), &found); err != nil {
		return nil, fmt.Errorf("the app's Bonjour browser: %v", err)
	}
	out := make([]luminex.ExternalService, len(found))
	for i, f := range found {
		out[i] = luminex.ExternalService{Instance: f.Instance, Port: f.Port, Txt: f.Txt}
	}
	return out, nil
}

// Other copies of the tool on the network (luminex/peers.go). The desktop says it
// is there and looks for the others on its own mDNS socket; here the app does both
// through the system: it registers PeerInstance with PeerTxt as the service
// PeerService, browses for that service, and hands every change of the result to
// SetPeers.

// PeerService is the Bonjour type every copy registers.
func PeerService() string { return luminex.PeerService }

func peerSelf(name string) luminex.PeerSelf {
	return luminex.PeerSelf{Name: name, Version: version, Kind: "tablet"}
}

// PeerInstance is the name to register this copy under. name is the tablet's name.
func PeerInstance(name string) string {
	instance, _ := luminex.PeerRecord(peerSelf(name))
	return instance
}

// PeerTxt is the TXT record to register, as a JSON object of strings.
func PeerTxt(name string) string {
	_, txt := luminex.PeerRecord(peerSelf(name))
	b, _ := json.Marshal(txt)
	return string(b)
}

// SetPeers takes what the app's browser lists for PeerService now, in the shape
// Browse returns. The app's own registration may be in it; it is left out here.
func SetPeers(js string) {
	found, err := parseBrowse(js)
	if err != nil {
		luminex.Warnf("other copies: %v", err)
		return
	}
	luminex.ReportPeers(found)
}

// Start serves the page on 127.0.0.1 and starts the first scan. port 0 picks a
// free one. With dryRun true every write to a device is logged, not sent.
// It returns the page's address; a second call returns the same address.
func Start(port int, dryRun bool) (string, error) {
	mu.Lock()
	defer mu.Unlock()
	if started != "" {
		return started, nil
	}
	luminex.DryRun = dryRun
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
	if err != nil {
		return "", err
	}
	mux := app.NewMux(version, commission.Options{Tablet: true})
	commission.Start()
	addr := ln.Addr().String()
	current = &listener{addr: addr, ln: ln}
	go current.serve(luminex.LocalOnly(mux))
	go current.watch()
	started = fmt.Sprintf("http://localhost:%d/", ln.Addr().(*net.TCPAddr).Port)
	luminex.Logf("%s %s (tablet app) at %s, dry run %v", app.Title, version, started, dryRun)
	return started, nil
}

// listener is the page's listening socket, replaced when it stops taking
// connections.
type listener struct {
	addr string
	mu   sync.Mutex
	ln   net.Listener
}

var current *listener

func (l *listener) get() net.Listener {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.ln
}

// serve answers the page for as long as the app runs, on a new socket whenever
// the one it has is closed.
func (l *listener) serve(h http.Handler) {
	for {
		ln := l.get()
		err := http.Serve(ln, h)
		luminex.Errorf("server: %v: listening on %s again", err, l.addr)
		ln.Close()
		for {
			if ln, err = net.Listen("tcp", l.addr); err == nil {
				break
			}
			time.Sleep(time.Second)
		}
		l.mu.Lock()
		l.ln = ln
		l.mu.Unlock()
	}
}

// check connects to the page's own address and, if nothing takes the connection,
// closes the socket so serve opens a new one. iOS takes a suspended app's
// sockets away without telling it: Accept goes on waiting on a socket that
// refuses every connection (seen on an iPad after 90 minutes in the background,
// 11 Dec 2026), so the page stayed offline until the app was restarted.
// It reports whether the socket was working.
func (l *listener) check() bool {
	c, err := net.DialTimeout("tcp", l.addr, 2*time.Second)
	if err == nil {
		c.Close()
		return true
	}
	luminex.Errorf("server: nothing is listening on %s (%v): closing the socket to open a new one", l.addr, err)
	l.get().Close()
	return false
}

// watch checks the socket every few seconds. A suspended app runs nothing, so
// the first check after a suspension comes as the app wakes.
func (l *listener) watch() {
	for range time.Tick(3 * time.Second) {
		l.check()
	}
}

// CheckServer makes sure the page's server still takes connections, and opens
// its socket again if not. The app calls it when it comes to the front and when
// its page says nothing reaches the server; the server also checks by itself
// every few seconds. It reports whether the server was working.
func CheckServer() bool {
	mu.Lock()
	l := current
	mu.Unlock()
	if l == nil {
		return false
	}
	return l.check()
}

// Log writes a line from the app or its page to the tool's log. The page sends
// what happens to its link to the server this way, as a script message to the
// app, because a request to the server is the thing that may not be working.
func Log(msg string) {
	msg = strings.Join(strings.Fields(msg), " ")
	if len(msg) > 400 {
		msg = msg[:400] + "…"
	}
	luminex.Logf("page: %s", msg)
}

// StopOutput sends sACN "stream terminated" for any universe being output. The
// app calls it when it goes to the background, where iOS soon suspends it.
func StopOutput() {
	sacn.Output().Stop()
}
