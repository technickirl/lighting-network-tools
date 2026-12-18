# Lighting Network Tools

One tool for Luminex gear: change a node's DMX, IOs and process blocks on a system
that is already addressed, or commission a new one by scanning, addressing, naming
and factory resetting devices.

The device list (scan, numbering, addressing, naming, reset) is `../internal/commission`
and the per-node Configure page is `../internal/nodeconfig`. Their device calls and what
real devices were seen to do are in `../docs/device-list.md`, `../docs/configure-page.md`
and `../docs/device-facts.md`.

## Views

Four views across the top: **Devices**, **Node**, **Fixtures** and **sACN**. Devices has three
parts (All devices, Address & reset, Groups), Fixtures two (All nodes, By universe) and sACN two (View, Control); each is described
below under the name it had as a view of its own, and the page remembers which part each was on.

The page opens on Devices, **All devices** (called **Configure** below), for changing what a node does on a system that is
already addressed: DMX, IOs, process blocks. It lists the devices with a Configure
button on each node. It has no ticks, no Apply and no Factory reset, so nothing in it
can re-address the system. A device Scan is not finding can be added by address here.

**Address & reset** is the commissioning page: the numbering table (each device type
Paired or Sequence, with its third octet, start and name prefix), what to apply
(addresses, device names, LED, web password off), ticks, Apply settings and Factory reset. A page reload stays on the view you were on; a new tab opens on All devices.

**Node** is one node's configure page, with a chip for every LumiNode in the device list along the top (they wrap onto more rows on a big rig). Click a chip to switch node: the tab you were on (RDM, say) stays. A node has five tabs: **Device** (what it is, Identify, Reboot, name and address; it opens here), **Quick Setup**, **Profiles**, **RDM** and **Advanced** (process blocks, IOs, DMX port state and startup buffers). On the RDM tab each port has an **RDM** tick box: ticked is on; ticking asks first, as discovery can make older fixtures flicker, and unticking turns it off at once. A chip's dot is green when the node can be opened, amber while a job has it and red when it cannot be opened, with the reason in its tooltip. The open node is kept in the page's address, so a reload or a bookmark comes back to it.

**Port tiles.** On All devices, each LumiNode's row has a tile per DMX port (`porttiles.js`): the universe that feeds
it (`5` for sACN 5, `A5` for Art-Net 5, `HTP` / `BKP` / `SW` / `XF` for a merge block, `IN` for a DMX input, `–` when
nothing is patched), the port number in the corner, a green bar when RDM is on, a stripe in the process block's colour
(both colours when it has two) and a light: cyan and pulsing for data coming in, amber when the stream has stopped and the
port holds its last levels, grey for no data, red for a port the node reports broken. The tooltip gives the long form.
It only reads: `GET /api/node/<ip>/porttiles` asks the node for `/api/processblock`, `/api/IO` and `/api/dmx/ports`
every 5 s while All devices is on show, never while a job runs or the page is in the background, and a node that fails
is asked again after 30 s. The app keeps each node's answer for 4 s, so a laptop and an iPad showing the list share one
read. Nodes that are unreachable, share an address or are in a job get no tiles. Fakes only so far (18 Dec 2026).

**Switch port strip.** Under each GigaCore on All devices is one square per port: green with link, dark without,
red when the port is disabled, with its group's colour along the top (striped for a trunk or ISL) and a yellow dot
when PoE is powering something. The tooltip gives the port's legend, group and speed. It only reads, every 10 s while
All devices is on show and no job has the switch: Gen2 `GET /api/ports/port`, `/api/groups/group` and `/api/poe/ports`;
Gen1 `GET /config/ports` and `/config/groups`. On Gen1 only the group is certain: the link shows when a field of the
port's record reads `Up` or `Down`, and disabled and PoE are not read. Fakes only so far (18 Dec 2026).

**Groups** reads each GigaCore Gen1's groups (Luminex's name for VLANs): name, VLAN ID, and the ports in each,
with the colour the switch gives each group (`POST /api/groups/read` sends GET requests to `/config/groups` and
`/config/ports`). **Name groups** sets names for groups 2 and up on the ticked switches (1 to 16 letters, numbers,
spaces, `- _ .`): it reads the groups, sends each renamed group back with its ports, tagged ports, VLAN ID and IGMP
settings unchanged, saves, then reads back and fails if a name did not take or anything else about the group changed.
Gen1 only.

**Profiles:** a set of groups plus a port layout for each switch size, remembered by the app. They are kept by the
tool in one file, `group-profiles.json`, in the user's config folder (`~/Library/Application Support/luminex-commission/`
on a Mac, `%AppData%` on Windows, `~/.config` on Linux; set `LUMINEX_PROFILES_FILE` to use another path), so they are
there the next time it starts. A profile's group names and VLAN IDs are the same on every switch; the ports are set per
size (10, 12, 16, 26 ports...) on a tab each, so one profile can hold a GigaCore 10 and a GigaCore 12 layout. A switch
is matched by the number of ports it reports; one with no layout in the profile is skipped and says why. *Add size* can
start a new layout empty or as a copy of another (ports beyond the new size are dropped). Profiles saved by the
earlier single-size version are read as a profile with one layout. *New profile* opens a grid of groups against ports: click a
cell to make that port untagged (U) or tagged (T) in that group; a port left in no group is in Management (click a
cell in the Management row to put a port back there). The **ISL** row (there by default, like groups 2 and 3) sets which ports
are links to other switches. Until you click one of its ports it leaves each switch's own ISL ports alone (and the
profile then refuses to put one of them in a group); once set, the ports shown are exactly the ISL ports, and set with none
ticked it turns every ISL port back into Management (*leave as they are* undoes that). Changing ISL ports is previewed with a dashed
outline and a warning, since it can cut switches off from each other. *Save as profile* on a switch's card starts one from what
that switch has now. *Export* and *Import file…* move a profile between computers. *Use* picks the profile; for each ticked
switch the page then draws its ports now and the ports after, side by side with an arrow, outlining the ports that change.
Apply sends each switch the layout for its own size (`action: groupprofile`, only the groups that differ), then reads every
group back and fails if one did not end up as the profile says. It refuses a port that is an ISL link on that switch and a
group number the switch does not have. (`GET /api/groups/profiles`, `POST /api/groups/profiles/save` and `/delete`.)

**Fixtures** lists the RDM fixtures on every LumiNode in the device list, from the ports with RDM
on: per node and port, a table by DMX address (channels, personality, manufacturer, model, label,
software, sensors), with fixtures that share channels or run past 512 in red. **Read all nodes**
asks each fixture over Art-Net RDM and changes nothing (addresses, labels, personalities, identify,
READDRESS… and factory reset keeping the address are on the node's RDM tab); it skips a node in a job, one sharing an
address and one this computer cannot reach. **Only fixtures with a problem** filters to the clashes,
and **Export CSV** saves everything read, UIDs included. RDM is turned on per port on the node's
Configure page, RDM tab (see `../docs/configure-page.md`, "RDM"). Used on a real rig of eight LumiNode 12s on
12 Nov 2026.

**Fixtures, By universe** (`rdm-universe.js`) works one universe at a time. **Read ports** asks every node in the device
list (and every other maker's RDM node found by an ArtPoll) which universe each DMX output port sends, and changes nothing.
A port's universe is what feeds it, as the node names it (`sACN U5`, `Art-Net 5`), since its RDM universe is only reliable
once RDM is on; another maker's node gives only its Art-Net port-address, so its ports go under Art-Net. A chip per universe
then shows its ports and how many have RDM on. **RDM on for N ports** turns RDM on for every LumiNode port on that universe
that has it off (one `PUT /api/node/<ip>/rdm/<port>` each, a node's ports one after another, nodes in parallel), waits for
each node's search to settle as the RDM tab does, and reads the fixtures. It fires at once, in amber, and its tooltip and the
page say why: each port's frame counters reset and the search can make older fixtures flicker. The fixtures on the universe
are one list by address, across every node and port, with channel overlaps, a run past 512 and a UID found on two ports in
red. **Turn back off** switches off only the ports this page turned on (remembered per browser tab, so a reload keeps it);
**RDM off for all** switches off every port on the universe that has RDM on, whoever turned it on;
leaving the page leaves RDM as it is. The server's guards apply as on the RDM tab: no switch on a node a job has, nor on
another maker's node (read only, if RDM is already on there). **Rediscover all** has every port on the universe with RDM
on search its line again (for fixtures still powering up when RDM went on), waits for each list to change and settle (or
25 s), and reads.

The fixtures show as tiles, as on a node's RDM tab (**TABLE** switches to rows; the choice is kept), each with its node
and port. A tap on a tile identifies that fixture, and a tap on another moves the identify there; a double tap opens the
fixture page beside the tiles (address, label and personality under **EDIT**, the fixture's own settings, sensors,
**RESTART…** and **FACTORY RESET…** with **KEEP ADDRESS**). A tap on a tile's address opens the keypad at the bottom of the
screen: **SEND & NEXT** sets it and moves to the next fixture on the universe, whichever node it is on, and its warnings
check every fixture on the universe. **FOLLOW ID** identifies the keypad's fixture and every ticked one; **ID OFF** turns
identify off on all of them. Every identify this page turned on goes off when another universe is picked or the page
closes. Each is the same request the RDM tab sends, to the node the fixture is on.

Fixtures on the universe can be selected across nodes: a tick on each tile or row, and a **Select** row (All, one button per model,
None). The bar above the list does what the RDM tab's does, to every selected fixture whichever node it is on: **ID ON** /
**ID OFF**, **PERSONALITY…** and **SETTING…** (one model only), **READDRESS…** (in patch order across the universe, from a
start address, each the new mode's footprint after the last or every N channels; the preview warns about unselected
fixtures anywhere on the universe that the new patch would overlap) and **FACTORY RESET…** (with KEEP ADDRESS, on by
default). Each is the same request per fixture as the RDM tab sends; a node's fixtures go one after another and nodes run
side by side. **STOP** stops after the fixture each node is changing. Each row shows how its fixture went. Tested against
`cmd/fakenode` only (one node, two universes), not yet on a real rig or across two nodes; whether a LumiNode's Art-Net
universe number matches another maker's port-address for the same universe is not yet checked.

**Fixtures, Layout** (`fx-layout.js`) addresses a rig from a drawing of it, the way RDMrop does (Tom Crosbie's
tool, where the idea comes from). A layout is a grid of squares made before the fixtures are addressed: each
square is a place a fixture hangs and carries the universe and DMX address the fixture there is to have. The
fixtures read over RDM (the same read as All nodes, every universe at once) are cards beside it, each showing
universe · address, name, model and mode. **Tap a card**: the fixture identifies, so you can see which light
it is, and a blue bar says what is being placed. **Tap the square where that light hangs** (with a mouse, or
drag the card onto it): the page sends the fixture the square's address, and the mode chosen for its type
under **Mode on drop** when it is not already in it, reads it back, and records the fixture on that square.
The square goes green when the fixture is on the square's address, orange when something does not match (it
is plugged into another universe, the address did not take, its channel count differs from the square's, or
it shares channels), red when the send failed, grey when the fixture placed there is not in this read. A
fixture on a port of another universe is still sent the address, with a warning: RDM cannot move it to
another line. A tap on a placed square identifies its fixture and offers **SEND AGAIN** and **UNLINK**
(unlinking sends nothing).

**AUTO MATCH** (on by default) fills the layouts in from what RDM already shows: after each read, and each
change to a layout, every unplaced fixture that is alone on an empty square's universe and address is placed
there, on every layout, in one request and with nothing sent to any fixture. What is left is the work to do:
fixtures not yet on a planned address, and squares in orange whose fixture does not match (another universe, a
different channel count). **Hide matched** (on by default) leaves the fixtures that are placed and on their
address out of the card list, and the count over it reads "matched" and "to do". Two fixtures on one address
are both left for the operator. A square unlinked by hand is not matched again until the page is reloaded;
**LINK MATCHING** does the same once, by hand, and includes those. **ROUTING** draws each universe's cable through its
squares in address order.

**PRINT PLAN** shows the layout as a sheet to print or save as a PDF: its name and the date, a line per universe
(how many fixtures, the last channel used), the drawing cropped to its squares with each one's universe,
address and the fixture placed there (and the routing, when ROUTING is on), then a table of every square in
universe and address order: channels, label, fixture, model, mode, RDM UID and whether it is on its address.
**PRINT / SAVE AS PDF** opens the browser's print dialog, where Save as PDF makes the file; the paper is
landscape. The fixtures are as of the last Read fixtures. Checked in Chrome on a Mac (18 Dec 2026); not yet
in the iPad app, whose web view may not offer printing.

**Fixtures with cells.** A fixture whose parts are controlled separately (a panel's zones, a batten's pixels) is
a block on the layout, as many grid cells wide and high as it has cells, and still one fixture with one address:
RDM addresses the fixture, never a cell. **BY FIXTURE** draws each as one block with its universe and address;
**BY CELL** draws its cells, numbered in the fixture's own order with cell 1 marked, and the fixture's universe
and address on the block's edge. Everything else (placing, moving, the routing, PRINT PLAN) works the same in
both, and PRINT PLAN prints the view that is showing, with each cell's first DMX channel under its number when
the layout knows it. Cells come from three places: a grandMA2 layout import, which keeps every sub-fixture's
cell where the console has it; the
**cells across × down** fields of GRID…, with the corner cell 1 is in; and a fixture profile imported from a
GDTF file on sACN › Control, which GRID… and **CELLS…** (for the selected squares) offer by name: the profile
gives the cells' arrangement, their order, each cell's first channel and the channel count. The GDTF import
reads a mode's cells from the geometry its channels are repeated on (`Profile.cells`). Checked with a real
grandMA2 export of 200 Creamsource Vortex 8s in mode 32 (8 cells, 4 × 2) and that fixture's GDTF file, whose
cell order matched the console's (18 Dec 2026). **Control cells**: a console's cell for the whole fixture (a Vortex's ninth), which its layout
piles on one spot for every fixture, is kept with its fixture. BY CELL draws it as a small ring on the block;
**CONTROLS GROUPED** gathers them all in one strip over the drawing instead, in universe and address order, each
coloured as its fixture's square is, and a tap on one is a tap on that square. PRINT PLAN marks it ◆.

**Fixture types.** A square can say what its fixture is: the name of a fixture profile from sACN › Control (import
the fixture's GDTF file there). A console's layout file does not say what its fixtures are, so the grandMA2 import
form has a **type** list: the profile gives the channel count and each cell's first channel, by cell number, and the
cells stay where the console has them, so a fixture hung turned or flipped keeps its own cell order. In EDIT LAYOUT,
CELLS… with a profile picked (**SET TYPE**) does the same for the selected squares, for a rig of several types;
squares that already have that type's cells keep their arrangement, the others take the profile's. The type shows in
the square's tooltip and in PRINT PLAN's table. A placed fixture whose RDM maker and model are not the profile's, or
whose personality is not one the profile lists, turns its square orange and says why. A cell's column and row on
import are its rank among the fixture's own cells, so a fixture drawn on its side on the console is still a block
with no holes. Checked with a real grandMA2 export of 139 Vortex 8s in a four-cell mode, 48 of them turned a
quarter turn either way (18 Dec 2026); the model and personality checks only against made-up fixtures.

**Zoom.** **−**, **＋** and the percentage (back to full size) zoom the drawing, as do a pinch on a trackpad and ctrl with
the wheel; **FIT** shows the whole layout. Placing, selecting and moving work at any zoom.

Layouts are made in the tool: **＋ NEW**, then **EDIT LAYOUT**. **GRID…** adds rows × columns of squares from a
universe and address with a channel count each, numbered across the rows, down the columns or snaking, from
any corner, and moves to the next universe when one is full. A tap on an empty cell adds one square from the
U / A / ch fields, which then move on. Tap squares to select them (in order; a mouse can drag a box), drag to
move, **# RENUMBER…** for new addresses in the order selected or by position, **DELETE** to remove them.
**IMPORT grandMA2…** reads a layout exported on the console (`Export Layout 1 "front"`, the XML in its
importexport folder): each fixture becomes a square where it sits on the console's layout, and its fixture
number gives the address, universe × 1000 + address (2033 is universe 2, address 33; the multiplier can be
changed). There is no undo and no export back to the console.

**A grandMA2 show file.** The same button takes a whole show file (`.show.gz`, as the console or onPC saves it;
any file that is not `.xml` is taken to be one). The tool reads it itself (`POST /api/fixture-layouts/ma2show`,
`internal/ma2show`) and lists every layout in it with its fixture count: tick the ones to bring in, **ALL** or
**NONE**, and **IMPORT** makes one layout here for each, under the console's name (a name already in use gets a
number after it). What the show file adds to a layout XML:

- **Addresses come from the show's patch**, not from the fixture number, so a fixture with only a channel ID, or one
  numbered some other way, still lands on its real universe and address. A fixture that is not patched is left out.
- **The fixture's name** on the console is the square's label.
- **Cells are the console's sub-fixtures**: the patch says which sub-fixture is the fixture's master, so the control
  cell is known and not worked out from where cells are piled, and each cell's first channel is its sub-fixture's own
  address. A fixture with sub-fixtures also gets a channel count, which is an estimate (each sub-fixture runs to the
  next one's address, and the last is taken to be as long as the one before it, or as its channel count if it is the
  master).
- **Fixture types**: the form lists the console's fixture types on the ticked layouts, with a profile list beside
  each. A type is matched by itself when exactly one profile's name has every word of the console's name; pick
  another, or **Not said**. A profile gives the channel count and each cell's first channel, as at the XML import.

The show file's format is the console's own and not published: the reader was worked out from four real show files
(2022 to 2026) and checks every offset and count it reads. A layout it cannot follow to the end is offered with what
was read and marked **part read**; one with no fixtures read is listed but cannot be ticked. Boxes, text, images and
colours on a layout are not brought in, nor are macro, group or preset elements, and the file is never written. On
all four files every layout was read in full (43, 15, 8 and 5 layouts; the largest 2,112 cells) and the patch of one was
compared line by line with a second reading of the same file. One layout was also compared with the console's own
`Export Layout` of the same show (695 cells of 139 five-cell fixtures): every cell had the same fixture, sub-fixture
number, centre and size, in the same order, so a layout comes out the same way up from either import (18 Dec 2026).
That fourth file showed that a patch layer's two numbers need not match, which the first version took as the mark of
a layer: 240 of its fixtures and seven of its layouts were missed or part read until that was dropped. Cells drawn
by hand on a console are not quite in line: cells nearer than a quarter of a cell are one row or column (at the XML import too, when the file gives cell sizes).

The tool keeps the layouts (`fixture-layouts.json` in the config folder, `LUMINEX_LAYOUT_FILE` to move it;
`GET /api/fixture-layouts`, `POST /api/fixture-layouts/save|delete|place`), so the laptop and an iPad see the
same ones. Which fixture is on which square is kept by universe and address, apart from the drawings: a
fixture placed on one layout shows as placed on every layout with that square, and renumbering a square
leaves the fixture with the old address. The only things sent to a fixture are the address and mode on a
drop or SEND AGAIN, and identify; under `DRY_RUN=1` nothing is sent and the square is marked placed in
orange. Checked against the fake node with a mouse (18 Dec 2026); not yet on real fixtures or by touch on an
iPad. The grandMA2 XML import was checked against RDMrop's sample file and one real export.

**sACN, View** shows what is arriving on each sACN universe: a chip per universe, wrapping onto more rows, with a dot for its state (green one source, grey nothing
arriving, amber two sources at the same priority, red could not listen), and for the one picked its source
and frame rate and all 512 levels (0-255, or **Levels in %**), updated eight
times a second. It only listens. Nothing in this view changes a level or a device; the one thing it
sends is the join for each universe's multicast group (an IGMP report), which is how a switch knows
to pass that universe to this computer. It starts listening (UDP 5568, shared with other sACN
software on the computer) the first time the view is opened.

- **Universes to listen to** takes a list such as `1-8, 33` (up to 128 at once) and is remembered
  between runs (`sacn.json` in the user config folder). Universes a source announces (E1.31
  universe discovery, which not every console sends) are added by themselves, and so is anything
  sent straight to this computer.
- A universe's sources are listed by priority, each with its address, priority and rate.
  **On the wire** is what a node would output: the highest priority wins, and where sources share
  it each channel takes the highest level. Two sources at the same priority turn the tile amber,
  since that is usually a mistake. Clicking a source shows that source alone; its tooltip has its
  slot count, lost and late packets and CID.
- A source that stops stays listed as lost for 30 seconds. Preview data is shown but never counts
  as on the wire. Per-address priority (start code 0xDD) is noted, not applied.
- On Linux a socket can join 20 groups unless `net.ipv4.igmp_max_memberships` is raised; a
  universe that could not be joined says so on its tile.

`go run ./cmd/fakesacn` is a pretend console for trying it. Its packets go to 127.0.0.1 unless
it is given `--multicast` or `--to`, which put levels on a real network. Checked against it only
(25 Nov 2026): not yet tried with a real console or through a real switch.

**sACN, Control** makes this tool a small sACN source, for testing a rig without a console.
**Nothing is sent until Start output, and it never starts by itself**: every run begins with the
output off and every level at zero. While it is sending, any node listening to those universes
puts the levels on its DMX outputs, so treat Start like bringing up a fader on a desk.

- **Universes**: a chip for each universe in the output (one with a fixture patched, a level set, or added
  here). Its **tick box** is whether it is sent: untick one and it is left out of the output, with its patch
  and levels kept, and receivers are told it stopped if the output is on. **Select all** and **Deselect all**
  tick or untick them all. **Add universe** adds one with nothing on it, ticked: it is sent with every channel
  at zero. Clicking a chip's name shows only that universe's fixtures (**All** shows every one) and points the
  Channels tab and the patch form at it. What is ticked is kept in `sacn-send.json` beside the patch.
- The bar: the network connection to send from (chosen by the operator, never guessed; it is
  remembered), the priority (0-200, default 100) and the source name, all fixed while sending.
  **Stop output** tells receivers the source has stopped, so nodes go back to their other sources
  at once; levels are kept. **Clear all levels** puts every fixture at its profile's defaults and
  everything else at zero. If another source is heard on a universe this tool sends, a banner names
  it and says who wins: the higher priority, or the higher level per channel when they are equal.
  The tool will not begin sending a universe such a source is on at the same or a lower priority
  (or with per-channel priorities): **Start output** is disabled and says who is there, and the
  server refuses the start, a universe tick, a level or a patch that would add that universe while
  sending. Tick **Send over other sources** to send anyway. A source at a higher priority is not in
  the way, as nodes follow it. A universe not listened to yet is listened to for about a second
  first. It is best effort: a source sending unicast straight to the nodes is not heard here, nor
  is anything when the tool cannot listen (the banner says so).
- **Fixtures**: add fixtures to the patch (name, profile, universe, address, how many in a row;
  names ending in a number count up). Each gets a tile with its dimmer (or all its channels when it
  has no dimmer), Off, Full, Highlight and Remove, and its other channels under More. **Remove
  selected**, beside Select all and Select none, takes every selected fixture off the patch at
  once (Select all, then Remove selected, empties it); there is no confirmation. **Starting
  from M select every N** then **Select** replaces the selection with the Mth fixture along the
  patch (in address order) and every Nth after it: from 1 every 2 is the odd ones, from 2 every 2
  the even ones.
  Two fixtures cannot share a channel.
- Click a fixture's name to select it. With two or more selected, the one at the lowest address
  (lowest universe first) is the **master**: its faders, Off, Full and Highlight move every
  selected fixture, each channel going to the channel of the same type on the others (so a Dimmer
  + RGBW master moves a plain Dimmer's dimmer and nothing else). The others still move on their
  own from their own tiles. The selection belongs to the page, not the tool, so a laptop and an
  iPad can each have their own.
- **Highlight** fades a fixture to its profile's highlight levels over half a second, to find it
  on the rig; clicking again fades it back to the levels it had before. The levels belong to the
  profile, one per channel: by default the dimmer at 50% (128), red, green and blue at full and
  cyan, magenta and yellow at zero, with other channels left where they are (a profile with no red, green or blue brings up its
  white, warm and cool instead). Several fixtures can be highlighted at once. A fader moved on a
  highlighted channel goes back to its earlier level when the highlight ends, and Clear all
  levels ends every highlight.
- **Channels**: all 512 channels of any universe. Click to select (Shift-click for a range), then
  the fader or 0 / 50% / Full. Setting a level on a universe with no fixtures adds it to the output;
  **Take this universe out** removes it from the output again (also how an added, empty universe is removed).
- **Profiles**: a profile is a name and its channels in DMX order, each with a type (dimmer, red,
  green, blue, white, amber, lime, uv, warm, cool, cyan, magenta, yellow, cct, pan, tilt, zoom,
  strobe, other), a
  default level and a highlight level (empty leaves the channel alone when highlighting). Nine plain ones are built in. **New profile** or **Copy** opens the editor;
  **Export** saves one as a `.sacn-profile.json` file and **Import a profile file…** loads one, for
  sharing between computers. On the Fixtures view, **Patch** on an RDM fixture adds it at its own
  universe, address and channel count, with a profile named after its model and personality. The
  fixture is asked over RDM what each channel is (SLOT_INFO for the type, SLOT_DESCRIPTION for the
  name, both reads; `GET /api/node/<ip>/rdm/<port>/fixture/<uid>/slots`), so the profile gets
  typed channels and the standard highlight: dimmer 50%, red, green and blue 100%, cyan, magenta
  and yellow 0. A fixture that answers neither gets plain numbered channels and no highlight until
  they are set in the editor. A profile already saved under that name is used as it is.
  **Import GDTF…** takes one or more `.gdtf` fixture files (from gdtf-share.com or the maker) and adds a
  profile for each DMX mode, named after the fixture and the mode. Channel types, 16-bit pairs, default
  and highlight levels come from the file; the cells of a batten are numbered; a mode with no dimmer
  starts its colours at zero, so patching it lights nothing. A mode that uses more than one DMX break
  is left out and named. Wheels, channel sets and macros are not read. The file's RDM details are kept
  with each profile (maker ID, model ID, and which personality is which mode), and shown beside its
  name. A fixture read over RDM with those IDs on that personality is then patched with that profile
  by **Patch** and **Patch all**, ahead of anything made from what the fixture says, and its fixture
  page names the profile on a **GDTF profile** line. The channel count must agree too: where the file's
  mode has another count than the fixture reports, the line says so and the profile is not used. A
  personality that is one mode in one software version and another in the next is not matched (the
  fixture's software version is not compared), and a file with no personalities in it matches by model
  and channel count when only one of its modes has that count. Many files leave the RDM part empty;
  the import note says when. Tried only on files made for the tests, not yet on a maker's own file
  (18 Dec 2026).
- **Patch all**: above the Fixtures list there is a button per sACN universe that fixtures were
  read on (`Universe 1 · 5 fixtures`; a universe on two ports or two nodes is one button). It
  patches them all, in address order, and says what it did: how many were patched, how many were
  already in the patch, which profiles are new, and each fixture it could not patch with the reason.
  Nothing is sent to a fixture or a node beyond the RDM reads of its channels.
- **No duplicates** (Patch and Patch all): a fixture already in the patch at that universe and
  address is left alone; a fixture whose channels would overlap another is refused before any
  profile is made. A profile is found first by name, the model and personality (the personality's
  number, `mode 3`, when the fixture gives it no name, so two modes never share a profile; a
  saved profile of that name with another channel count is not used). Failing that, a profile
  whose channels are the same types in the same order is used, so a one-channel dimmer takes the
  built-in Dimmer and a red, green, blue fixture takes RGB; channels of type `other` never match.
  Only then is a new profile made.
- **16-bit channels**: a channel ticked **Fine** in the editor is the low half of a 16-bit pair
  with the channel before it (pan and pan fine, dimmer and dimmer fine, any type). The pair is one
  fader on the tile, shown in percent, driving both DMX channels; Off and Full set both halves, and
  a fine channel's highlight follows its coarse one (full with it, otherwise zero, so 50% is 128
  and 0). A fine channel has to come straight after its coarse channel and takes its type. With a
  master, a 16-bit fader moves a 16-bit follower's pair and the coarse half of an 8-bit one. A
  fixture patched from RDM gets its pairs from its fine slots (a fine slot that does not follow
  its coarse one, as in pan, tilt, pan fine, tilt fine, is left as a plain channel).
- **Pan and tilt sit at half**: a profile made from RDM gives pan and tilt a default of 128, and
  picking either type in the editor fills 128 in, so a moving light starts centred and Clear all
  levels returns it there. Profiles saved earlier are not changed.
- It sends up to 32 universes at 40 Hz each, multicast with a TTL of 1, and announces them
  (universe discovery).
- **Send to** picks how. **multicast** (the default, and the normal sACN way) sends each universe once,
  to its group, from the connection chosen in **From**. **Luminex nodes (unicast)** sends every universe
  straight to each LumiNode and LumiCore in the device list that answers, with no multicast at all: data,
  stream-terminated and discovery packets alike, to UDP 5568 on each node, which ignores the universes it
  does not use. It is for where multicast cannot be sent: iOS refuses it to an app without Apple's
  multicast entitlement, so on an iPad build it is the default. The nodes are the ones in the list when
  the output starts (at most 64); the bar lists them, and names any found since, which a Stop and Start
  takes in. The server checks each address (IPv4, not multicast or broadcast). The choice is saved with
  the other output settings (`sacn.json`). **Not yet tried on a real node**: whether a LumiNode outputs
  sACN sent to its own address still needs a rig test. Every packet goes to every node, so 32 universes
  to 20 nodes is 25,600 packets a second. The patch and the operator's profiles are kept in the user config folder
  (`sacn-patch.json`, `sacn-profiles.json`) and so are shared with an iPad; levels are not kept.
  Under `DRY_RUN=1` the output runs but nothing is sent. Quitting the tool while sending just stops
  the packets, and receivers time out after 2.5 s.
- `POST /api/sacn/out/start` (`interface`, `priority`, `name`, and `sendTo` `multicast` or `unicast` with
  `destinations`, the nodes' IPv4 addresses), `/stop`, `/levels`, `/clear`, `/release`, `/fixtures/add`,
  `/fixtures/remove`, `/fixtures/highlight`, `/profiles/save`, `/profiles/delete`; `GET /api/sacn/out` is the whole state.

Sent to real nodes on 25 Nov 2026 (two LumiNode 4s, v2.9.1, ports on sACN U1-4): universe 1 at
priority 100, all zeros, then channel 1 at 128 for ten seconds. Port 1 of both nodes went from
`idle` to `streaming` within three seconds and stopped taking frames when the output stopped (see
`../docs/device-facts.md`). That was driven through the API; the page's own buttons and the
Fixtures, Profiles and Patch parts have only run in dry run, and nobody has yet watched a fixture
respond. `SACN_LIVE_IFACE=<name> go test -run LiveLoopback ./internal/sacn` checks the sockets on
a computer (all-zero levels on universe 63999).

## Using it from an iPad

**Remote access** at the top of the right-hand column turns on access from another device on the
network, such as an iPad on an access point on the show network. It is **on every time the tool starts**
(since 1.6.7; start it with `--no-lan` to have it off), with the saved PIN if there is one, else a new
random PIN shown on this computer's page and in its window. It listens on every network this computer is
on, Wi-Fi included, so anyone there who has the PIN can sign in: turn it off on a network you don't trust.
**Turn on** listens on each of this computer's own addresses as well (same port), lists the addresses
to open on the iPad (e.g. `http://192.168.1.201:3800`), and shows a six-digit PIN; the header shows
REMOTE ACCESS ON (a setting: it does not mean a device is connected). The iPad gets a PIN page first (it signs in as soon as the sixth digit is in, and sends the PIN in the background rather than as a form, so the browser has no insecure-form warning to show); the right PIN signs it in for 12 hours (a cookie
other sites cannot use). Five wrong PINs lock PIN entry for a minute. **New PIN** signs every device
out; **Turn off** closes the listeners and drops open connections. Only this computer can see the PIN
or switch access: on the iPad the switch is shown disabled. A signed-in device can do everything the
laptop can, including addressing and resets, so keep the PIN to the people running the job. Devices
still talk to the rig from this computer, over its wired port. If the computer's addresses change
while it is on (a cable plugged in), it starts or stops listening on them within a few seconds. On
Windows the firewall may ask the first time.

**Saved PIN.** Below the PIN, **Set a PIN** (or **Keep this PIN** while access is on) saves a six-digit
PIN on this computer, so it turns on with the same PIN every time and the iPad's PIN does not change
from show to show. **Change** picks another one; saving while access is
on uses it straight away and signs every device out. **New PIN** while on is a random one for this time
only. **Use random** forgets the saved PIN. It is kept, readable only by you, in
`lan-pin.json` in the tool's settings folder (`~/Library/Application Support/luminex-commission/` on a
Mac, `%AppData%\luminex-commission\` on Windows; `LUMINEX_LAN_PIN_FILE` moves it).

**On a phone.** On a screen up to 700 px wide the page switches to a phone layout by itself: one
column, the right-hand column below the page, the address-numbering, Fixtures and Other Art-Net nodes
tables as one card per row, and buttons and fields sized for a finger (fields use 16 px text, so iOS
does not zoom in on them). Nothing is left out. **Page layout** in the right-hand column (below
Remote access) chooses **Auto**, **Phone** or **Desktop**; each browser remembers its own choice, so a
tablet can be set to Phone, or a phone to the full layout.

## Two copies on one network

Two people can share one copy (the second joins through **Remote access** with the PIN): they then
see the same list and the same job, and only one job runs at a time. Two separate copies, such as the
desktop tool and the iPad app, know nothing of each other's jobs, and both can change the same device
at once.

So every copy says it is there and looks for the others, over mDNS as the service `_lnt-tools._tcp`.
While another copy is on the network, a banner on every tab names its computer and version, with
**Open that copy** when that copy has Remote access on (it asks for that copy's PIN). The banner goes
within a second or two of the other copy quitting, or after 35 s if it just vanished.

A copy also says which devices it is running a job on (address, factory reset or settings), from the
start of the job until it is done. The other copies then hold off those devices: the banner says what
that copy is doing, **Apply** and **Factory reset** are disabled while one of the ticked devices is in
its job, the server refuses a job or settings run that includes one (409, nothing sent), and the
Configure page of such a node is locked as it is during this copy's own job. The lock goes when the
other copy says its job is done, or after 35 s if that copy vanished. It is by agreement only: two
jobs started in the same instant both run, a job shorter than about 0.1 s is never announced, and
RDM and sACN control are not covered. More than about 75 devices in one job locks every device in
the other copies.

A copy sends its computer's name, version, (with Remote access on) its page's addresses and port, and
while a job runs its kind and the serials of its devices.
Checked between two desktop copies on one Mac and between a Mac and the iPad app in the simulator
(9 Dec 2026); not yet on Windows, a Raspberry Pi or a real iPad. The job lock was checked between two
desktop copies in dry run against the fakes; the iPad app's side of it only compiles so far.

## Raspberry Pi (headless, starts at boot)

For a Pi 5 (or 4) on 64-bit Raspberry Pi OS with the desktop, [`pi/`](pi/README.md) has a script
that does all of this plus fixed addresses, SSH, VNC and the tool's page on the Pi's screen. By hand:

The 64-bit build ran on a real Pi 5 on 29 Nov 2026; the 32-bit one has not run on a real Pi. Download `LightingNetworkTools-<version>-linux-armv6.tar.gz` for 32-bit Pi
OS (any Pi, including a Pi 1 Model B) or `-linux-arm64.tar.gz` for 64-bit Pi OS on a Pi 3 or later
(`cat /proc/device-tree/model` says which Pi it is), or build both with `./scripts/build.sh`. Copy it over:

```bash
scp LightingNetworkTools-<version>-linux-armv6.tar.gz pi@<pi-address>:
```

On the Pi, unpack it, rename it and save the PIN that iPads and laptops will sign in with:

```bash
tar -xzf LightingNetworkTools-*-linux-armv6.tar.gz && mv LightingNetworkTools-*-linux-armv6 LightingNetworkTools
```

```bash
./LightingNetworkTools --save-pin 123456
```

Then create `/etc/systemd/system/luminex-commission.service`:

```ini
[Unit]
Description=Lighting Network Tools
After=network-online.target
Wants=network-online.target

[Service]
User=pi
ExecStart=/home/pi/LightingNetworkTools --no-open
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now luminex-commission
```

**Remote access** is on at start, which a Pi needs, because nobody can open its own page to
turn it on (`--lan` from 1.6.6 is still accepted and changes nothing). Open `http://<pi-address>:3800` on the iPad or laptop and sign in with the PIN. The page
itself is only on the Pi, so the switch and the PIN controls stay disabled for every other
device. To change the PIN, run `--save-pin` again and then `sudo systemctl restart luminex-commission`.
With no saved PIN, it picks a random one at each start and prints it to the log
(`journalctl -u luminex-commission`). `--save-pin ""` removes the saved PIN. The PIN file is
`~/.config/luminex-commission/lan-pin.json`.
Run it as the same user that saved the PIN (`User=pi`), or the service will not find the PIN file.
Logs: `journalctl -u luminex-commission -f`. For a dry run, add `Environment=DRY_RUN=1` under
`[Service]`.

Give `eth0` a static address on the show network (`nmcli`). Pi OS's mDNS service (avahi) shares
UDP 5353 with the tool's scanner, which should work but has not been tested; if scans find nothing,
`sudo systemctl disable --now avahi-daemon`. A Pi has no battery-backed clock, so on a network with
no time server the log timestamps are wrong.

## Which devices a batch includes

In Address & reset, a device is ticked when it first appears, and **Apply** and
**Factory reset** act on everything ticked, so check the list before you click. If you
untick a device it stays unticked across scans, page reloads and address changes until
you tick it again or quit the tool. Configure's Network dialog still changes its own
node, ticked or not.

## Getting to a node's configure page

- **Configure view:** a **Configure** button on each node, whether or not it is being
  addressed, ticked or not.
- **Address & reset view:** the same button on each row. As soon as a row shows
  Addressed ✓, it opens the node at its new address.
- **Addressed list:** each entry has the button too, and keeps it after that batch
  has been swapped out and left the scan list. It uses the device's current address
  if it is on the list, otherwise the last address it was given.

Each device opens on the **Node** tab of the same page (before 2.0.0 it was a browser tab of its own; an old `/configure/?ip=…` address still lands on that node).
The button is disabled, with a tooltip saying why, for a switch, a device in a
running job, a dry-run entry, or an address no adapter on this computer can reach.

## Run

```bash
DRY_RUN=1 ./dist/LightingNetworkTools-<version>-macos-arm64.command     # safe
./dist/LightingNetworkTools-<version>-macos-arm64.command               # live (or double-click it), opens http://localhost:3800
go run .                                                             # from source (Go 1.26+)
```

**One copy at a time.** Started while a copy is already running (a Pi's service, or the Terminal window or menu bar
copy still up after the browser tab was closed), it prints `Lighting Network Tools is already running at
http://localhost:3800`, opens that page (unless `--no-open`) and exits, instead of starting a second copy on 3801: two
copies would both scan and run jobs, and only one can hold UDP 6454 for RDM. It asks the busy port's `/api/state`, so
it also finds a copy of an older version (and says when the versions differ). A copy in the other mode (`DRY_RUN=1`
against live) is not opened: it says so and exits with 1, so quit that one first. If something else holds 3800 it
moves on to 3801 and up as before. `--port N` or `PORT=N` skips the check and keeps the old walk to the next free
port. On Windows the message stays up for 5 s before the console window closes.

Options: `--no-open`, `--port N`, `PORT=N`, `--no-lan` (remote access off at start), `--save-pin NNNNNN` (save the PIN and exit), `MDNS_BACKEND=mdns|dns-sd`,
`DEVICE_PORT=N`, `DEVICE_ARTNET_PORT=N` and `ARTNET_LISTEN_PORT=N` (testing only). RDM
needs UDP 6454: close any other Art-Net software on the laptop, or the RDM views fall back
to what each node has overheard. Releases ship each Mac binary in a zip, which keeps
it executable. They are not notarised: the first time, use System Settings → Privacy &
Security → Open Anyway, or run `xattr -d com.apple.quarantine <file>` once. Build with `./scripts/build.sh` or `scripts\build.bat`.

**The Mac app.** `./scripts/build-mac-app.sh` (a Mac with the Xcode command line tools; `build.sh` runs it too) makes
`dist/Lighting Network Tools.app` and `dist/LightingNetworkTools-<version>-macos-app.zip`: the same program for Apple silicon
and Intel, built with cgo for a menu bar icon (`app_darwin.go`, `app_darwin.m`), with the icon in `icon/`. Started from
the app there is no Terminal window: the log is `~/Library/Logs/LightingNetworkTools.log` (the run before is kept as
`LightingNetworkTools.previous.log`), and the menu bar icon (a symbol of three joined dots with the letters LC) has Open in Browser, Show Log and Quit. Clicking the app again
while it runs opens the page. macOS asks once to allow it on the local network (System Settings → Privacy & Security →
Local Network); until that is allowed the scan cannot send and the log shows `no route to host`. Options go through
`open`: `open "Lighting Network Tools.app" --env DRY_RUN=1 --args --no-open`. The binary inside, started from a shell,
behaves as the `.command` does.

## Real hardware

Checked on 4 Nov 2026 on a GigaCore 16tf (v1.9.2) and a LumiNode 12 (v2.9.1): both
addressed and named `.8` to `.9` and back, with both Configure buttons opening the
node at its new address. An open Configure tab locked during the job and moved
itself to `.9`, and the Network dialog moved the node back through a job. Add by
address recognised both as the devices Scan had found.

Passwords have only been tested on the fakes, not on a real device with one set.

## While a job runs

A Configure tab opened from the list follows its device by serial:

- **During a job:** the tab says why, its write buttons are disabled, and the server
  answers writes with 409. The tab buttons still work, and so do reads.
- **After an address change:** the tab moves itself to the new address.
- **Network dialog:** changing the address there runs a job, so mDNS confirms it. A
  mask or gateway change with the same address is sent directly.

## Passwords

A password entered once works for jobs and for Configure, and follows the device to
its new address. It is held in memory only, never written to disk or logged. Trying
order: none, then `admin` with a blank password, then ask.

## Add by address

Under the device list, for a device Scan is not finding. It asks the device what it
is (LumiNode, LumiCore or GigaCore Gen2; Gen1 has no API that can say), and the
device stays listed across scans.

Address changes are confirmed by mDNS, so a device mDNS cannot see will end as "Not
seen afterwards" even when the change worked. A device with a password set cannot be
added this way yet.

## Other Art-Net nodes

Under the device list in All devices and in Address & reset: nodes from any maker (MA,
ETC, ELC, Swisson, DMXking, ...) that answer an ArtPoll, with their name, maker, address,
MAC, universes, whether they do RDM, firmware and their own status line. Nothing on the
node itself can be changed from here. Luminex devices answer too; those already in the
device list are counted, not repeated. A node sharing its address with another is marked.

**RDM** on a node's row opens it in the Node view with two tabs: Device (what its
ArtPollReply says) and RDM, the same RDM tab as a LumiNode's (tiles and table, the fixture
page, identify, Follow ID, address, label and personality edits, batch actions,
Rediscover, CSV). The other tabs are disabled. Everything goes over Art-Net: the node's
ports and their universes come from its ArtPollReply, the fixtures from ArtTodRequest and
ArtRdm, and Rediscover is an ArtTodControl flush. The differences from a LumiNode:

- RDM is turned on and off at the node itself. The tab shows what the node says (Art-Net
  4's per-port "RDM disabled" flag; an older node never sets it, so its ports show on).
- A row is a universe, not a port: ports sending the same universe are one row ("Ports 1
  and 2"), since every RDM request to the universe goes out on all of their lines and the
  replies cannot be told apart. Ports are numbered in the order the node lists them.
- There is no fallback to what the node has overheard: if the node does not answer over
  Art-Net, the read fails with the reason.
- A node that shares its address with another gets no RDM button.

These nodes are also in the Fixtures view. Patch there is disabled for them, because a
node does not say which sACN universe feeds a port. Under `DRY_RUN` the RDM SETs and the
flush are logged, not sent; the reads still go out.

**Find Art-Net nodes** sends the first poll. It needs this computer's Art-Net port (UDP
6454), so other Art-Net software on the same computer (a console's offline editor, say)
cannot open it while the tool runs, which is why the tool waits to be asked. After the
first poll every Scan polls again. The maker comes from the node's ESTA manufacturer ID;
one the tool does not know shows as `ESTA <hex>h`.

## Not done yet

- A dry-run edit on the configure page shows the badge, but its toast still says
  "updated" and the page shows the old values, because nothing was sent.
- A Configure tab opened by typing an address in its own IP box does not follow a
  device or lock.
