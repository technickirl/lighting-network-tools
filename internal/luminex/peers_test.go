package luminex

import (
	"net"
	"strings"
	"testing"
	"time"
)

func resetPeers(t *testing.T) {
	t.Helper()
	clear := func() {
		peers.Lock()
		peers.list, peers.onChange = map[string]*Peer{}, nil
		peers.Unlock()
	}
	clear()
	t.Cleanup(clear)
}

func testIface(cidr string) Iface {
	ip, n, _ := net.ParseCIDR(cidr)
	return Iface{Address: ip.String(), ipnet: n}
}

// A copy's answer is read back as that copy, and a goodbye as it leaving.
func TestPeerAnswerRoundTrip(t *testing.T) {
	txt := map[string]string{"id": "aabbccddeeff", "name": "Desk Mac", "ver": "2.4.0", "kind": "desktop", "port": "3800", "ips": "192.168.1.10"}
	pkt, err := peerAnswer("lnt-aabbccddeeff", txt, 3800, net.ParseIP("192.168.1.10"), peerTTL)
	if err != nil {
		t.Fatal(err)
	}
	got := parsePeerPacket(pkt, "lnt-000000000000")
	if got.asked || len(got.gone) != 0 || len(got.txt) != 1 {
		t.Fatalf("parsed %+v", got)
	}
	back := got.txt["lnt-aabbccddeeff"]
	for k, v := range txt {
		if back[k] != v {
			t.Errorf("txt %s = %q, want %q", k, back[k], v)
		}
	}
	bye, err := peerAnswer("lnt-aabbccddeeff", txt, 3800, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	got = parsePeerPacket(bye, "lnt-000000000000")
	if len(got.txt) != 0 || len(got.gone) != 1 || got.gone[0] != "lnt-aabbccddeeff" {
		t.Fatalf("goodbye parsed %+v", got)
	}
}

// Our question is one a copy answers; the scan's question for devices is not.
func TestPeerQuestion(t *testing.T) {
	q, err := peerQuestion()
	if err != nil {
		t.Fatal(err)
	}
	if !parsePeerPacket(q, "lnt-1").asked {
		t.Error("the peer question was not taken as one")
	}
	dev, _ := buildQuery()
	if parsePeerPacket(dev, "lnt-1").asked {
		t.Error("the device scan's question was taken as a peer question")
	}
	if got := parsePeerPacket([]byte{1, 2, 3}, "lnt-1"); got.asked || got.txt != nil {
		t.Errorf("junk parsed as %+v", got)
	}
}

func TestPeerFromTxt(t *testing.T) {
	ifaces := []Iface{testIface("192.168.1.5/24")}
	// Our own record, and one with no ID, are not peers.
	if _, ok := peerFromTxt("x", map[string]string{"id": "me"}, nil, ifaces, "me"); ok {
		t.Error("own record taken as a peer")
	}
	if _, ok := peerFromTxt("x", map[string]string{"name": "n"}, nil, ifaces, "me"); ok {
		t.Error("record without id taken as a peer")
	}
	// The address on our own subnet is the one offered, wherever it is in the list.
	p, ok := peerFromTxt("x", map[string]string{"id": "a", "name": "PC", "ver": "2.4.0", "port": "3800", "ips": "10.0.0.9, 192.168.1.20"}, nil, ifaces, "me")
	if !ok || p.URL != "http://192.168.1.20:3800/" || p.Kind != "desktop" {
		t.Errorf("peer %+v", p)
	}
	// No port: the copy offers no page (access from other devices off, or a tablet).
	p, _ = peerFromTxt("x", map[string]string{"id": "a", "kind": "tablet", "ips": "192.168.1.20"}, net.ParseIP("192.168.1.20"), ifaces, "me")
	if p.URL != "" || p.Kind != "tablet" || p.Name == "" {
		t.Errorf("tablet peer %+v", p)
	}
	// Text from the network: nothing but parsed addresses reaches the URL, and names are cut and cleaned.
	p, _ = peerFromTxt("x", map[string]string{"id": "a", "name": "evil\x00\n<script>" + strings.Repeat("x", 200), "kind": "<b>", "port": "3800", "ips": "evil.example/x?,javascript:alert(1)"}, nil, ifaces, "me")
	if p.URL != "" || p.Kind != "desktop" || strings.ContainsAny(p.Name, "\x00\n") || len([]rune(p.Name)) > peerNameMax {
		t.Errorf("hostile peer %+v", p)
	}
	p, _ = peerFromTxt("x", map[string]string{"id": "a", "port": "99999", "ips": "192.168.1.20"}, nil, ifaces, "me")
	if p.URL != "" {
		t.Errorf("bad port gave %q", p.URL)
	}
}

func TestPeerListSeenGoneExpire(t *testing.T) {
	resetPeers(t)
	changes := 0
	OnPeersChange(func() { changes++ })
	now := time.Now()
	a := Peer{ID: "a", Name: "PC", instance: "lnt-a"}
	if !peerSeen(a, now) {
		t.Error("a new copy is a change")
	}
	if peerSeen(a, now.Add(10*time.Second)) {
		t.Error("the same copy heard again is not a change")
	}
	a.URL = "http://192.168.1.20:3800/"
	if !peerSeen(a, now.Add(20*time.Second)) {
		t.Error("its page appearing is a change")
	}
	if peersExpire(now.Add(40 * time.Second)) {
		t.Error("expired 20 s after it was last heard")
	}
	if got := Peers(); len(got) != 1 || got[0].URL != a.URL {
		t.Fatalf("peers %+v", got)
	}
	if !peersExpire(now.Add(20*time.Second + peerExpiry + time.Second)) {
		t.Error("not expired")
	}
	peerSeen(a, now)
	if !peerGone("lnt-a") || peerGone("lnt-a") || len(Peers()) != 0 {
		t.Error("goodbye")
	}
	// A flood of made-up copies stops at the limit.
	for i := 0; i < peerMax+10; i++ {
		peerSeen(Peer{ID: string(rune('A' + i))}, now)
	}
	if len(Peers()) != peerMax {
		t.Errorf("%d peers kept, want %d", len(Peers()), peerMax)
	}

	// A tablet's browser reports the whole list each time, its own record included.
	ReportPeers([]ExternalService{
		{Instance: "lnt-" + peerID(), Txt: map[string]string{"id": peerID(), "name": "me"}},
		{Instance: "lnt-b", Txt: map[string]string{"id": "b", "name": "Desk Mac", "ver": "2.4.0"}},
	})
	if got := Peers(); len(got) != 1 || got[0].Name != "Desk Mac" || changes != 1 {
		t.Fatalf("reported peers %+v, %d changes", got, changes)
	}
	ReportPeers(nil)
	if len(Peers()) != 0 || changes != 2 {
		t.Errorf("after an empty report: %+v, %d changes", Peers(), changes)
	}
}

// The record says where the page is only while other devices may open it.
func TestPeerRecord(t *testing.T) {
	on := false
	self := PeerSelf{Name: "Desk Mac", Version: "2.4.0", Kind: "desktop", Port: 3800, LAN: func() bool { return on }}
	inst, txt := PeerRecord(self)
	if inst != "lnt-"+peerID() || txt["id"] != peerID() || txt["name"] != "Desk Mac" || txt["ver"] != "2.4.0" || txt["kind"] != "desktop" {
		t.Errorf("record %q %v", inst, txt)
	}
	if _, has := txt["port"]; has {
		t.Error("port given with access from other devices off")
	}
	on = true
	if _, txt = PeerRecord(self); txt["port"] != "3800" {
		t.Errorf("port %q with access on", txt["port"])
	}
}
