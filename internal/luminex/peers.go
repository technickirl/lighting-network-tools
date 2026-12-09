package luminex

// Other copies of this tool on the network.
//
// Two copies know nothing of each other's jobs: both can address or reset the
// same devices at once. So every copy says it is there, over mDNS as the
// service _lnt-tools._tcp, and looks for the others; the page then warns and
// offers the other copy's page. A copy also says which devices it is running a
// job on (SetPeerBusy), so the others can hold their own jobs and writes off
// those devices until it has finished (PeerBusyWith). That is by agreement
// only: a copy that says nothing, or starts in the same second, is not stopped.
//
// The desktop does both on one socket of its own on UDP 5353 (StartPeers),
// shared with the OS's mDNS service as the scan's socket is. A tablet app
// cannot open that socket, so it registers and browses through the system
// (PeerRecord, ReportPeers).
//
// Everything a peer says is text from the network: it is cut to size here and
// must be escaped on the page. Its address is only ever built from parsed IPs.

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/dns/dnsmessage"
	"golang.org/x/net/ipv4"
)

// PeerService is the mDNS service type every copy registers.
const PeerService = "_lnt-tools._tcp"

const (
	peerTTL      = 120              // seconds, in the records
	peerQuery    = 10 * time.Second // how often a copy asks who else is there
	peerExpiry   = 35 * time.Second // a copy not heard from for this long is gone
	peerMax      = 32               // copies kept: a flood of made-up ones cannot grow the list
	peerNameMax  = 64
	peerShortMax = 24
	peerIDMax    = 64  // a device ID in a busy list
	peerBusyMax  = 128 // device IDs kept from one copy
	busyEntries  = 4   // TXT entries a busy list may fill; more devices than fit says "all"
)

// Peer is another running copy of the tool.
type Peer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`    // its computer's name
	Version string `json:"version"` // its release
	Kind    string `json:"kind"`    // "desktop" or "tablet"
	URL     string `json:"url"`     // its page for other devices; "" when it has none to offer
	// What it is doing now: the kind of job ("apply", "reset", "settings") and the IDs
	// (Device.ID) of the devices it is on. BusyAll: more devices than it could list.
	Job     string   `json:"job,omitempty"`
	Busy    []string `json:"busy,omitempty"`
	BusyAll bool     `json:"busyAll,omitempty"`

	instance string
	seen     time.Time
}

// PeerSelf is what this copy says about itself.
type PeerSelf struct {
	Name    string      // this computer's name; empty takes the hostname
	Version string      //
	Kind    string      // "desktop" or "tablet"
	Port    int         // the page's port
	LAN     func() bool // whether other devices may open the page now; nil means never
}

var peers = struct {
	sync.Mutex
	id       string
	self     PeerSelf
	list     map[string]*Peer // by ID
	onChange func()
	job      string        // what this copy is doing now, "" when nothing
	busy     []string      // the devices it is doing it to, sorted
	kick     chan struct{} // our record changed: say it again now
}{list: map[string]*Peer{}, kick: make(chan struct{}, 1)}

// SetPeerBusy says which devices this copy is running a job on, by Device.ID, and
// what kind; no devices means it has finished. The other copies are told at once.
func SetPeerBusy(job string, ids []string) {
	ids = append([]string(nil), ids...)
	sort.Strings(ids)
	if len(ids) == 0 {
		job = ""
	}
	peers.Lock()
	same := peers.job == job && strings.Join(peers.busy, "\x00") == strings.Join(ids, "\x00")
	peers.job, peers.busy = job, ids
	peers.Unlock()
	if same {
		return
	}
	select {
	case peers.kick <- struct{}{}:
	default:
	}
}

// PeerBusyWith is the other copy that says it is running a job on this device, if one does.
func PeerBusyWith(id string) (Peer, bool) {
	if id == "" {
		return Peer{}, false
	}
	for _, p := range Peers() {
		if p.BusyAll {
			return p, true
		}
		for _, b := range p.Busy {
			if b == id {
				return p, true
			}
		}
	}
	return Peer{}, false
}

// busyTxt adds this copy's job and busy devices to its TXT record: the IDs joined
// by commas over busy0, busy1…, each within a TXT entry's 255 octets. An ID that
// cannot be written so, or more IDs than fit, says busyall instead: better that
// the others hold off every device than miss one.
func busyTxt(txt map[string]string, job string, ids []string) {
	if len(ids) == 0 {
		return
	}
	txt["job"] = peerText(job, peerShortMax)
	entries := []string{""}
	for _, id := range ids {
		if id == "" || len(id) > peerIDMax || strings.ContainsAny(id, ",=") || peerText(id, peerIDMax) != id {
			entries = nil
			break
		}
		last := len(entries) - 1
		switch {
		case entries[last] == "":
			entries[last] = id
		case len("busy0=")+len(entries[last])+1+len(id) <= 255:
			entries[last] += "," + id
		default:
			entries = append(entries, id)
		}
		if len(entries) > busyEntries {
			entries = nil
			break
		}
	}
	if entries == nil {
		txt["busyall"] = "1"
		return
	}
	for i, e := range entries {
		txt["busy"+strconv.Itoa(i)] = e
	}
}

// busyFromTxt reads another copy's job and busy devices into p.
func busyFromTxt(p *Peer, txt map[string]string) {
	p.BusyAll = txt["busyall"] == "1"
	for i := 0; i < busyEntries; i++ {
		for _, id := range strings.Split(txt["busy"+strconv.Itoa(i)], ",") {
			if id = peerText(id, peerIDMax); id != "" && len(p.Busy) < peerBusyMax {
				p.Busy = append(p.Busy, id)
			}
		}
	}
	if p.BusyAll || len(p.Busy) > 0 {
		p.Job = peerText(txt["job"], peerShortMax)
	}
}

// peerSame says nothing the page shows differs between two records of a copy.
func peerSame(a, b *Peer) bool {
	return a.Name == b.Name && a.Version == b.Version && a.Kind == b.Kind && a.URL == b.URL &&
		a.Job == b.Job && a.BusyAll == b.BusyAll && strings.Join(a.Busy, ",") == strings.Join(b.Busy, ",")
}

// peerID is this copy's own ID, new at every start.
func peerID() string {
	peers.Lock()
	defer peers.Unlock()
	if peers.id == "" {
		b := make([]byte, 6)
		_, _ = rand.Read(b)
		peers.id = hex.EncodeToString(b)
	}
	return peers.id
}

// OnPeersChange has f called whenever the list of other copies changes.
func OnPeersChange(f func()) {
	peers.Lock()
	peers.onChange = f
	peers.Unlock()
}

// Peers is the other copies on the network now, by name.
func Peers() []Peer {
	peers.Lock()
	out := make([]Peer, 0, len(peers.list))
	for _, p := range peers.list {
		out = append(out, *p)
	}
	peers.Unlock()
	sort.Slice(out, func(a, b int) bool {
		if out[a].Name != out[b].Name {
			return out[a].Name < out[b].Name
		}
		return out[a].ID < out[b].ID
	})
	return out
}

func peersChanged() {
	peers.Lock()
	f := peers.onChange
	peers.Unlock()
	if f != nil {
		f()
	}
}

// peerText makes text from the network safe to keep: printable, one line, cut to max.
func peerText(s string, max int) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, ""))
	s = strings.TrimSpace(s)
	if r := []rune(s); len(r) > max {
		s = string(r[:max])
	}
	return s
}

// PeerRecord is this copy's mDNS registration: the instance name and the TXT
// record. A tablet app registers it with the system; StartPeers sends it itself.
func PeerRecord(self PeerSelf) (instance string, txt map[string]string) {
	id := peerID()
	name := self.Name
	if name == "" {
		name, _ = os.Hostname()
		name = strings.TrimSuffix(name, ".local")
	}
	txt = map[string]string{"id": id, "name": peerText(name, peerNameMax), "ver": peerText(self.Version, peerShortMax), "kind": self.Kind}
	if self.LAN != nil && self.LAN() && self.Port > 0 {
		var ips []string
		for _, i := range LocalInterfaces() {
			if len(ips) < 8 {
				ips = append(ips, i.Address)
			}
		}
		txt["port"], txt["ips"] = strconv.Itoa(self.Port), strings.Join(ips, ",")
	}
	peers.Lock()
	job, busy := peers.job, peers.busy
	peers.Unlock()
	busyTxt(txt, job, busy)
	return "lnt-" + id, txt
}

// peerFromTxt builds a Peer from another copy's TXT record. from is the address
// its packet came from, when known. ok is false for our own record or one
// without an ID.
func peerFromTxt(instance string, txt map[string]string, from net.IP, ifaces []Iface, own string) (Peer, bool) {
	id := peerText(txt["id"], peerShortMax)
	if id == "" || id == own {
		return Peer{}, false
	}
	p := Peer{ID: id, Name: peerText(txt["name"], peerNameMax), Version: peerText(txt["ver"], peerShortMax), Kind: "desktop", instance: instance}
	if txt["kind"] == "tablet" {
		p.Kind = "tablet"
	}
	if p.Name == "" {
		p.Name = "another computer"
	}
	busyFromTxt(&p, txt)
	port, _ := strconv.Atoi(txt["port"])
	if port > 0 && port < 65536 {
		// The address offered is one on a subnet of ours: from the copy's own list
		// first, whose order does not change, as a copy with two network ports is
		// heard from both. Failing that, where its packet came from.
		var near, any net.IP
		var cands []net.IP
		for _, s := range strings.Split(txt["ips"], ",") {
			cands = append(cands, net.ParseIP(strings.TrimSpace(s)))
		}
		cands = append(cands, from)
		for _, ip := range cands {
			ip = ip.To4()
			if ip == nil || ip.IsUnspecified() || ip.IsMulticast() {
				continue
			}
			any = ip // ends as from, when there is one
			for _, i := range ifaces {
				if near == nil && i.ipnet != nil && i.ipnet.Contains(ip) {
					near = ip
				}
			}
		}
		if near == nil {
			near = any
		}
		if near != nil && !near.IsLoopback() {
			p.URL = fmt.Sprintf("http://%s:%d/", near, port)
		} else if near != nil {
			p.URL = fmt.Sprintf("http://localhost:%d/", port) // a second copy on this computer
		}
	}
	return p, true
}

// peerSeen records a copy heard from just now, and says whether the list changed.
func peerSeen(p Peer, now time.Time) bool {
	peers.Lock()
	defer peers.Unlock()
	old := peers.list[p.ID]
	if old == nil && len(peers.list) >= peerMax {
		return false
	}
	p.seen = now
	peers.list[p.ID] = &p
	return old == nil || !peerSame(old, &p)
}

// peerGone drops the copy registered as instance (it said goodbye).
func peerGone(instance string) bool {
	peers.Lock()
	defer peers.Unlock()
	for id, p := range peers.list {
		if p.instance == instance {
			delete(peers.list, id)
			return true
		}
	}
	return false
}

// peersExpire drops every copy not heard from since before now-peerExpiry.
func peersExpire(now time.Time) bool {
	peers.Lock()
	defer peers.Unlock()
	changed := false
	for id, p := range peers.list {
		if now.Sub(p.seen) > peerExpiry {
			delete(peers.list, id)
			changed = true
		}
	}
	return changed
}

// ReportPeers replaces the list with what a tablet app's own browser found.
func ReportPeers(found []ExternalService) {
	own, ifaces, now := peerID(), LocalInterfaces(), time.Now()
	next := map[string]*Peer{}
	for _, s := range found {
		if p, ok := peerFromTxt(s.Instance, s.Txt, nil, ifaces, own); ok && len(next) < peerMax {
			p.seen = now
			next[p.ID] = &p
		}
	}
	peers.Lock()
	changed := len(next) != len(peers.list)
	for id, p := range next {
		if old := peers.list[id]; old == nil || !peerSame(old, p) {
			changed = true
		}
	}
	peers.list = next
	peers.Unlock()
	if changed {
		logPeers()
		peersChanged()
	}
}

func logPeers() {
	list := Peers()
	if len(list) == 0 {
		Logf("other copies: none now")
		return
	}
	for _, p := range list {
		doing := ""
		if p.BusyAll {
			doing = fmt.Sprintf(" (running a %s job on many devices)", p.Job)
		} else if len(p.Busy) > 0 {
			doing = fmt.Sprintf(" (running a %s job on %s)", p.Job, strings.Join(p.Busy, ", "))
		}
		Logf("other copy: %q %s %s %s%s", p.Name, p.Kind, p.Version, p.URL, doing)
	}
}

// ───────────────────────── packets ─────────────────────────

const cacheFlush = dnsmessage.Class(1 << 15)

func peerNames(instance string) (service, inst, host dnsmessage.Name, err error) {
	if service, err = dnsmessage.NewName(PeerService + ".local."); err != nil {
		return
	}
	if inst, err = dnsmessage.NewName(instance + "." + PeerService + ".local."); err != nil {
		return
	}
	host, err = dnsmessage.NewName(instance + ".local.")
	return
}

// peerAnswer is this copy's records in one mDNS response: PTR, SRV, TXT and,
// with an address, A. ttl 0 says goodbye.
func peerAnswer(instance string, txt map[string]string, port int, ip net.IP, ttl uint32) ([]byte, error) {
	service, inst, host, err := peerNames(instance)
	if err != nil {
		return nil, err
	}
	b := dnsmessage.NewBuilder(nil, dnsmessage.Header{Response: true, Authoritative: true})
	b.EnableCompression()
	if err := b.StartAnswers(); err != nil {
		return nil, err
	}
	if err := b.PTRResource(dnsmessage.ResourceHeader{Name: service, Class: dnsmessage.ClassINET, TTL: ttl}, dnsmessage.PTRResource{PTR: inst}); err != nil {
		return nil, err
	}
	own := dnsmessage.ClassINET | cacheFlush
	if err := b.SRVResource(dnsmessage.ResourceHeader{Name: inst, Class: own, TTL: ttl}, dnsmessage.SRVResource{Target: host, Port: uint16(port)}); err != nil {
		return nil, err
	}
	keys := make([]string, 0, len(txt))
	for k := range txt {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var entries []string
	for _, k := range keys {
		if e := k + "=" + txt[k]; len(e) <= 255 {
			entries = append(entries, e)
		}
	}
	if err := b.TXTResource(dnsmessage.ResourceHeader{Name: inst, Class: own, TTL: ttl}, dnsmessage.TXTResource{TXT: entries}); err != nil {
		return nil, err
	}
	if ip4 := ip.To4(); ip4 != nil {
		if err := b.AResource(dnsmessage.ResourceHeader{Name: host, Class: own, TTL: ttl}, dnsmessage.AResource{A: [4]byte(ip4)}); err != nil {
			return nil, err
		}
	}
	return b.Finish()
}

func peerQuestion() ([]byte, error) {
	name, err := dnsmessage.NewName(PeerService + ".local.")
	if err != nil {
		return nil, err
	}
	b := dnsmessage.NewBuilder(nil, dnsmessage.Header{})
	if err := b.StartQuestions(); err != nil {
		return nil, err
	}
	if err := b.Question(dnsmessage.Question{Name: name, Type: dnsmessage.TypePTR, Class: dnsmessage.ClassINET}); err != nil {
		return nil, err
	}
	return b.Finish()
}

// peerPacket is what one mDNS packet says about copies of the tool.
type peerPacket struct {
	asked bool                         // it asks for the service, or for our own records
	txt   map[string]map[string]string // instance → TXT, for each copy it describes
	gone  []string                     // instances saying goodbye
}

func parsePeerPacket(pkt []byte, ownInstance string) (out peerPacket) {
	defer func() { // a malformed packet from anything on the network must not stop the tool
		if r := recover(); r != nil {
			out = peerPacket{}
		}
	}()
	var p dnsmessage.Parser
	h, err := p.Start(pkt)
	if err != nil {
		return
	}
	suffix := "." + PeerService + ".local."
	service := strings.ToLower(suffix[1:])
	if !h.Response {
		qs, _ := p.AllQuestions()
		for _, q := range qs {
			n := strings.ToLower(q.Name.String())
			if n == service || n == strings.ToLower(ownInstance)+suffix || n == strings.ToLower(ownInstance)+".local." {
				out.asked = true
			}
		}
		return
	}
	_ = p.SkipAllQuestions()
	var rrs []dnsmessage.Resource
	if a, err := p.AllAnswers(); err == nil {
		rrs = append(rrs, a...)
		if a, err := p.AllAuthorities(); err == nil {
			rrs = append(rrs, a...)
			if a, err := p.AllAdditionals(); err == nil {
				rrs = append(rrs, a...)
			}
		}
	}
	gone := map[string]bool{}
	for _, rr := range rrs {
		name := rr.Header.Name.String()
		switch body := rr.Body.(type) {
		case *dnsmessage.PTRResource:
			target := body.PTR.String()
			if strings.ToLower(name) == service && strings.HasSuffix(strings.ToLower(target), suffix) && rr.Header.TTL == 0 {
				gone[unescapeName(target[:len(target)-len(suffix)])] = true
			}
		case *dnsmessage.TXTResource:
			if strings.HasSuffix(strings.ToLower(name), suffix) && rr.Header.TTL > 0 {
				if out.txt == nil {
					out.txt = map[string]map[string]string{}
				}
				if len(out.txt) < peerMax {
					out.txt[unescapeName(name[:len(name)-len(suffix)])] = parseRawTxt(body.TXT)
				}
			}
		}
	}
	for g := range gone {
		out.gone = append(out.gone, g)
	}
	return
}

// ───────────────────────── the desktop's socket ─────────────────────────

// StartPeers makes this copy known to the others and keeps the list of them,
// until the returned stop is called, which says goodbye. If the socket cannot
// be opened it logs why and tries again later: the tool works without it.
func StartPeers(self PeerSelf) (stop func()) {
	quit, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		warned := false
		for {
			err := runPeers(self, quit)
			if err == nil {
				return
			}
			if !warned {
				Warnf("other copies: cannot listen for them (%v); trying again every 30 s", err)
				warned = true
			}
			select {
			case <-quit:
				return
			case <-time.After(30 * time.Second):
			}
		}
	}()
	var once sync.Once
	return func() {
		once.Do(func() { close(quit) })
		select {
		case <-done:
		case <-time.After(time.Second):
		}
	}
}

// runPeers holds the socket until quit (nil) or a fault (the error).
func runPeers(self PeerSelf, quit <-chan struct{}) error {
	conn, err := ListenMulticastUDP(mdnsGroup)
	if err != nil {
		return err
	}
	defer conn.Close()
	pc := ipv4.NewPacketConn(conn)
	_ = pc.SetMulticastLoopback(true) // a second copy on this computer hears us too
	_ = pc.SetMulticastTTL(255)       // mDNS: responders drop anything that has crossed a router

	instance, _ := PeerRecord(self)
	joined := map[int]bool{}
	sendEach := func(build func(Iface) ([]byte, error)) {
		seen := map[int]bool{}
		for _, i := range LocalInterfaces() {
			if seen[i.ifi.Index] || i.ifi.Flags&net.FlagMulticast == 0 {
				continue
			}
			seen[i.ifi.Index] = true
			ifi := i.ifi
			if !joined[ifi.Index] {
				_ = pc.JoinGroup(&ifi, mdnsGroup) // fails where the socket already joined; harmless
				joined[ifi.Index] = true
			}
			pkt, err := build(i)
			if err != nil {
				continue
			}
			if err := pc.SetMulticastInterface(&ifi); err == nil {
				_, _ = pc.WriteTo(pkt, nil, mdnsGroup)
			}
		}
	}
	answer := func(ttl uint32) {
		_, txt := PeerRecord(self)
		sendEach(func(i Iface) ([]byte, error) {
			return peerAnswer(instance, txt, self.Port, net.ParseIP(i.Address), ttl)
		})
	}
	question, err := peerQuestion()
	if err != nil {
		return err
	}
	ask := func() { sendEach(func(Iface) ([]byte, error) { return question, nil }) }

	type heard struct {
		pkt  []byte
		from net.IP
	}
	in, readErr := make(chan heard, 16), make(chan error, 1)
	go func() {
		buf := make([]byte, 9000)
		for {
			n, _, src, err := pc.ReadFrom(buf)
			if err != nil {
				readErr <- err
				return
			}
			var from net.IP
			if u, ok := src.(*net.UDPAddr); ok {
				from = u.IP
			}
			select {
			case in <- heard{append([]byte(nil), buf[:n]...), from}:
			default: // busy: mDNS repeats itself
			}
		}
	}()

	Logf("other copies: registered as %q (%s), listening", instance, PeerService)
	answer(peerTTL)
	ask()
	tick := time.NewTicker(peerQuery)
	defer tick.Stop()
	early := time.NewTimer(time.Second) // a second announcement and question, as mDNS asks for
	defer early.Stop()
	var lastAnswer time.Time
	own := peerID()
	for {
		select {
		case <-quit:
			answer(0)
			return nil
		case err := <-readErr:
			return err
		case <-early.C:
			answer(peerTTL)
			ask()
		case <-peers.kick: // a job began or ended here: the others should know now
			answer(peerTTL)
		case <-tick.C:
			ask()
			if peersExpire(time.Now()) {
				logPeers()
				peersChanged()
			}
		case h := <-in:
			got := parsePeerPacket(h.pkt, instance)
			if got.asked && time.Since(lastAnswer) > time.Second {
				lastAnswer = time.Now()
				answer(peerTTL)
			}
			changed := false
			for _, g := range got.gone {
				changed = peerGone(g) || changed
			}
			if len(got.txt) > 0 {
				ifaces := LocalInterfaces()
				for inst, txt := range got.txt {
					if p, ok := peerFromTxt(inst, txt, h.from, ifaces, own); ok {
						changed = peerSeen(p, time.Now()) || changed
					}
				}
			}
			if changed {
				logPeers()
				peersChanged()
			}
		}
	}
}
