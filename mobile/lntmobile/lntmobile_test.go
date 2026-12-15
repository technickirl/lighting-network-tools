package lntmobile

import (
	"net"
	"net/http"
	"testing"
	"time"
)

// The app's browser hands back JSON; it must become services with their TXT
// intact, and bad JSON must be an error the scan shows, not an empty list.
func TestParseBrowse(t *testing.T) {
	got, err := parseBrowse(`[{"instance":"LUM000000001","port":0,"txt":{"serial":"LUM000000001","ip_address":"192.168.1.20/16"}}]`)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Instance != "LUM000000001" || got[0].Txt["ip_address"] != "192.168.1.20/16" {
		t.Fatalf("got %+v", got)
	}
	if got, err := parseBrowse(`[]`); err != nil || len(got) != 0 {
		t.Fatalf("empty: %+v %v", got, err)
	}
	if _, err := parseBrowse(`not json`); err == nil {
		t.Fatal("bad JSON gave no error")
	}
}

// iOS can close a suspended app's listener. The page must be answered again on
// the same address without the app being restarted.
func TestServeListensAgain(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	l := &listener{addr: addr, ln: ln}
	go l.serve(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) }))
	get := func() error {
		c := http.Client{Timeout: time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
		r, err := c.Get("http://" + addr + "/")
		if err == nil {
			r.Body.Close()
		}
		return err
	}
	if err := get(); err != nil {
		t.Fatal(err)
	}
	ln.Close() // what iOS does to it
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if err = get(); err == nil {
			return
		}
		if time.Now().After(end) {
			t.Fatalf("not answering again after the listener closed: %v", err)
		}
	}
}

// deadListener is a socket iOS has taken from a suspended app: connections to
// it are refused, but Accept goes on waiting and returns no error.
type deadListener struct {
	net.Listener
	closed chan struct{}
}

func (d *deadListener) Accept() (net.Conn, error) {
	<-d.closed
	return nil, net.ErrClosed
}

func (d *deadListener) Close() error {
	select {
	case <-d.closed:
	default:
		close(d.closed)
	}
	return nil
}

// A socket that refuses connections while Accept still waits: the check must
// notice, and the page must be answered again on the same address.
func TestCheckReplacesADeadListener(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	l := &listener{addr: addr, ln: ln}
	if !l.check() {
		t.Fatal("a working listener was reported dead")
	}
	ln.Close()
	l.ln = &deadListener{Listener: ln, closed: make(chan struct{})}
	go l.serve(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) }))
	if l.check() {
		t.Fatal("a dead listener was reported working")
	}
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if l.check() {
			break
		}
		if time.Now().After(end) {
			t.Fatal("not listening again after the check")
		}
	}
	c := http.Client{Timeout: time.Second}
	r, err := c.Get("http://" + addr + "/")
	if err != nil {
		t.Fatal(err)
	}
	r.Body.Close()
}
