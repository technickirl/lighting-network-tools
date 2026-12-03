// Package app is Lighting Network Tools' web server without the program around it:
// the device list, the node configure page and sACN on one mux. The desktop
// build (luminex-commission-go) and the iPad app (mobile/lntmobile) both serve it.
package app

import (
	"net/http"
	"net/url"

	"github.com/technickirl/lighting-network-tools/internal/commission"
	"github.com/technickirl/lighting-network-tools/internal/nodeconfig"
	"github.com/technickirl/lighting-network-tools/internal/sacn"
)

// Title is the tool's name on the page and in /api/state, where a second launch
// looks for it to find a copy already running.
const Title = "Lighting Network Tools"

// ConfigurePath is where the node configure page's files are served.
const ConfigurePath = "/configure/"

// NewMux puts the device list at / and the node configure page's files under
// /configure/: the device list's page loads them into its Node view. /configure/
// itself was a page of its own before 2.0.0, so an old bookmark or open tab is
// sent to the same node in the Node view.
// The sACN view is a tab of the device list's page; its API is /api/sacn.
// opts.Version, Title and ConfigureURL are set here.
func NewMux(version string, opts commission.Options) *http.ServeMux {
	mux := http.NewServeMux()
	opts.Version, opts.Title, opts.ConfigureURL = version, Title, ConfigurePath
	commission.Mount(mux, opts)
	nodeconfig.Mount(mux, nodeconfig.Options{Locked: commission.Locked, Serial: commission.SerialAt, Version: version})
	sacn.Mount(mux)
	page := http.StripPrefix(ConfigurePath, http.FileServer(http.FS(nodeconfig.Assets())))
	mux.HandleFunc(ConfigurePath, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.URL.Path == ConfigurePath {
			to := "/"
			if ip := r.URL.Query().Get("ip"); ip != "" {
				to += "#" + url.Values{"node": {ip}, "id": {r.URL.Query().Get("id")}}.Encode()
			}
			http.Redirect(w, r, to, http.StatusFound)
			return
		}
		page.ServeHTTP(w, r)
	})
	return mux
}
