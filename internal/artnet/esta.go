package artnet

import "fmt"

// makers names the ESTA manufacturer IDs of companies whose nodes, gateways and
// consoles are likely to answer an ArtPoll on a show network. From ESTA's public
// list (tsp.esta.org, Control Protocols manufacturer IDs), read 29 Nov 2026.
var makers = map[uint16]string{
	0x050A: "ChamSys",
	0x0808: "Zero 88",
	0x21A4: "Chauvet",
	0x22A6: "Elation",
	0x2B28: "Visual Productions",
	0x4144: "ADB",
	0x414C: "Artistic Licence",
	0x4354: "City Theatrical",
	0x4446: "Doug Fleenor Design",
	0x454E: "ENTTEC",
	0x4C4C: "Luminex",
	0x4C52: "High End Systems",
	0x4C55: "LumenRadio",
	0x4D41: "MA Lighting",
	0x4D50: "Martin",
	0x4D56: "Avolites",
	0x4F43: "Obsidian (Offstage Controls)",
	0x5043: "Pathway Connectivity",
	0x5253: "Robe",
	0x5377: "Swisson",
	0x656C: "ELC",
	0x6574: "ETC",
	0x6864: "DMXking (JESE)",
	0x7068: "Pharos",
	0x736C: "Strand",
}

// Luminex is Luminex's ESTA manufacturer ID, as a LumiNode sends it.
const Luminex uint16 = 0x4C4C

// Manufacturer names an ESTA manufacturer ID, or gives it in hex when this tool
// does not know it. 0 is a node that did not fill the field in.
func Manufacturer(esta uint16) string {
	if n, ok := makers[esta]; ok {
		return n
	}
	if esta == 0 {
		return ""
	}
	return fmt.Sprintf("ESTA %04Xh", esta)
}
