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
	go serve(ln, addr, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok")) }))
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
