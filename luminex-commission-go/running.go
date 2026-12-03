package main

// One copy at a time. Started again while a copy is already running (the Pi's
// service, or the Terminal window or menu bar copy still up after the browser
// tab was closed), the tool used to start a second copy on the next port: two
// copies both scan, both run jobs, and only one can hold Art-Net UDP 6454 for
// RDM. Now a busy port is asked whether it is this tool, and if so the new
// launch opens the page of the copy already running and stops.

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/app"
	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

const appTitle = app.Title

// oldTitle is the tool's name before 2.3.0 (renamed 3 Dec 2026). A copy of an
// older version still running answers with it, and is still this tool.
const oldTitle = "Luminex Commission"

// running is what a copy already listening on a port says about itself.
type running struct {
	Title   string `json:"title"`
	Version string `json:"version"`
	DryRun  bool   `json:"dryRun"`
}

// commissionAt asks whatever holds 127.0.0.1:port whether it is this tool.
// /api/state answers on every version since the first, behind
// luminex.LocalOnly (a GET naming 127.0.0.1 passes it), and carries the title
// and version. Anything else on the port (another program, a refused or slow
// answer, other JSON) is not a copy of this tool.
func commissionAt(port int) (running, bool) {
	c := http.Client{Timeout: 1500 * time.Millisecond}
	res, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/api/state", port))
	if err != nil {
		return running{}, false
	}
	defer res.Body.Close()
	var r running
	if res.StatusCode != http.StatusOK || json.NewDecoder(res.Body).Decode(&r) != nil || (r.Title != appTitle && r.Title != oldTitle) {
		return running{}, false
	}
	return r, true
}

// listen takes 127.0.0.1:port, walking up to nine ports on when it is busy.
// With ask set (no --port or PORT given) each busy port is first asked whether
// it is a copy of this tool; if one is, listen returns no listener and that
// copy's port and answer instead.
func listen(port int, ask bool) (ln net.Listener, at int, other *running, err error) {
	for attempt := 0; attempt < 10; attempt++ {
		if ln, err = net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port)); err == nil {
			return ln, port, nil, nil
		}
		if ask {
			if r, ok := commissionAt(port); ok {
				return nil, port, &r, nil
			}
		}
		if attempt < 9 {
			luminex.Warnf("port %d busy, trying %d", port, port+1)
			port++
		}
	}
	return nil, port, nil, err
}
