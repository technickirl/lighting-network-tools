package commission

// A grandMA2 show file, sent as it is (.show.gz): the answer is its patch and its
// layouts, for the Layout tab to offer. Nothing is kept and nothing is sent to a
// device; the page saves the layouts the operator picks as it saves any other.

import (
	"fmt"
	"io"
	"net/http"

	"github.com/technickirl/lighting-network-tools/internal/luminex"
	"github.com/technickirl/lighting-network-tools/internal/ma2show"
)

// ma2ShowMaxUpload is the most a show file may be as sent (they are gzip; a big show
// is under 20 MB).
const ma2ShowMaxUpload = 128 << 20

func handleMa2Show(w http.ResponseWriter, r *http.Request) {
	fail := func(err error) { writeJSON(w, 400, map[string]string{"error": err.Error()}) }
	show, err := ma2show.Read(io.LimitReader(r.Body, ma2ShowMaxUpload+1))
	if err != nil {
		fail(err)
		return
	}
	if n, _ := io.Copy(io.Discard, io.LimitReader(r.Body, 1)); n > 0 {
		fail(fmt.Errorf("the file is larger than %d MB", ma2ShowMaxUpload>>20))
		return
	}
	if len(show.Layouts) == 0 {
		fail(fmt.Errorf("the show's patch was read (%d fixtures) but no layout was found in it", len(show.Fixtures)))
		return
	}
	luminex.Logf("Layout: read a grandMA2 show file, %d fixtures and %d layouts", len(show.Fixtures), len(show.Layouts))
	writeJSON(w, 200, show)
}
