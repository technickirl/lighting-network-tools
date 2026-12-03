package lntmobile

import "testing"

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
