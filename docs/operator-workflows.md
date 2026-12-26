# Operator workflow branch

Start on an isolated bench in dry run. Opening Overview does not scan devices or request RDM discovery. Read the scan and fixture timestamps separately. The monitor count is the last watch list seen by this browser.

- **Network** searches the existing device list. Select Configure to keep the list above the inspector. Expand the inspector to hide the list. Address & reset retains its separate selection and confirmations.
- **Fixtures** starts with the inventory. Read all nodes, then search by label, UID, model, name or IP. Select a row for Identify, RDM addressing, node configuration, Monitor, raw channels or patching. The RDM shortcut uses the last read. Read again after changing ports, cabling or node addresses.
- **DMX patch** shows the 512 slots of a discovered sACN universe. Click an overlap repeatedly to inspect each owner. The first gap uses the selected footprint. Free here means unoccupied in the discovery results. Check the console patch and non-RDM fixtures before assigning addresses. A grid click never changes an address. Use RDM & addressing for the existing selection and readdress preview.
- **Monitor** opens a watched universe or adds it to the draft watch list. Press Listen to change the shared watch list. Merged levels do not account for per-address priority.
- **Control** generates output. Patching while sending can change levels. Stop output ends transmission and retains levels. Clear restores fixture defaults and zeroes other channels. Stop Identify in the header covers Identify started by inventory or layout in this browser. Node and By universe have their own Identify controls.
- **Settings & history** toggles the existing remote access, layout and address history sidebar.

## Compatibility

Old layouts start at revision zero. A stale layout save can be saved under another name. Reload older clients before editing. Layout placements remain shared by universe and address. The revision check protects drawing edits and deletion, not simultaneous placement changes.

Patches without a stored RDM identity require manual verification. Remove fixtures before changing the size of their profile. A failed save leaves the in-memory change active. Resolve storage issues and repeat the save before restarting.

## Verification

Run `go test -race ./...`, `node internal/commission/combo_test.js` and `node internal/commission/operator_test.js`. With Playwright and its Chromium installed, run `node test-scripts/operator-browser.js`. The browser test intercepts all network requests. It covers desktop, tablet and phone widths.

Before using on hardware, test on an isolated rig with another operator watching the receiver. Check Stop from every workspace, release after a fader move, the unknown state after losing connectivity, Identify off after an interrupted read, and two clients editing a layout. Confirm the UI on an actual iPad and check the selected interface and destination before enabling output.
