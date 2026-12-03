#!/bin/bash
# commission-pi: turns a fresh Raspberry Pi OS (64-bit, with desktop) into a
# Lighting Network Tools box: the tool starts at boot, the Pi's screen (and VNC)
# shows its page, the wired port has fixed addresses, and SSH + VNC are on.
#
#   sudo ./commission-pi.sh setup --ip 192.168.1.181/24 --ip 2.199.200.201/8 [options]
#   sudo commission-pi update [LightingNetworkTools-<v>-linux-arm64.tar.gz]
#   sudo commission-pi ip 192.168.1.182/24 2.199.200.202/8 [--gateway A.B.C.D]
#   commission-pi status
#
# setup options:
#   --ip ADDR/PREFIX     a fixed address for the wired port (eth0); repeat for more
#   --gateway A.B.C.D    default gateway (leave out on a show network with no internet)
#   --pin 123456         the PIN iPads and laptops sign in with (else a random one each start)
#   --tarball FILE       install this release file instead of downloading the latest
#   --no-screen          don't open the page on the Pi's desktop at login
#   --wifi-off           WiFi stops connecting at boot (show machines: wired only)
#   --no-reboot          don't reboot at the end
#
# setup installs everything first and changes the network last, at the reboot,
# so a download over the current connection (DHCP or WiFi) still works. Run it
# again at any time: it only rewrites its own files. It copies itself to
# /usr/local/sbin/commission-pi for the update / ip / status commands.

set -euo pipefail

REPO="technickirl/lighting-network-tools"
APP_DIR="/opt/luminex-commission"
BIN="$APP_DIR/LightingNetworkTools"
SERVICE="luminex-commission"
CON="commission-eth0"
IFACE="eth0"
PORT=3800

die() { echo "commission-pi: $*" >&2; exit 1; }
say() { echo "==> $*"; }

need_root() { [ "$(id -u)" -eq 0 ] || die "run it with sudo"; }

# The desktop user: whoever ran sudo (the user made in Raspberry Pi Imager).
target_user() {
	local u="${SUDO_USER:-}"
	if [ -z "$u" ] || [ "$u" = root ]; then
		u="$(getent passwd 1000 | cut -d: -f1)"
	fi
	[ -n "$u" ] || die "cannot tell which user to run as; run it with sudo from that user"
	echo "$u"
}

valid_cidr() {
	[[ "$1" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})/([0-9]{1,2})$ ]] || return 1
	local i
	for i in 1 2 3 4; do [ "${BASH_REMATCH[$i]}" -le 255 ] || return 1; done
	[ "${BASH_REMATCH[5]}" -ge 1 ] && [ "${BASH_REMATCH[5]}" -le 32 ]
}

valid_ip() { valid_cidr "$1/32"; }

# ───────────── the tool ─────────────

install_binary() {
	local tarball="${1:-}" tmp
	tmp="$(mktemp -d)"
	if [ -z "$tarball" ]; then
		say "Finding the latest release of $REPO"
		local json url
		json="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest")" ||
			die "cannot reach GitHub; copy a LightingNetworkTools-<version>-linux-arm64.tar.gz over and use --tarball"
		url="$(echo "$json" | grep -o '"browser_download_url": *"[^"]*linux-arm64\.tar\.gz"' |
			head -n1 | sed 's/.*"\(https[^"]*\)"/\1/' || true)"
		[ -n "$url" ] || die "the latest release has no linux-arm64 file"
		say "Downloading $(basename "$url")"
		curl -fsSL -o "$tmp/release.tar.gz" "$url"
		tarball="$tmp/release.tar.gz"
	fi
	[ -f "$tarball" ] || die "no such file: $tarball"
	tar -xzf "$tarball" -C "$tmp"
	local f
	# Releases before the rename (3 Dec 2026) named it LuminexCommission-<version>-linux-arm64.
	f="$(find "$tmp" -maxdepth 1 -type f \( -name 'LightingNetworkTools-*-linux-arm64' -o -name 'LuminexCommission-*-linux-arm64' \) | head -n1)"
	[ -n "$f" ] || die "$tarball holds no LightingNetworkTools-*-linux-arm64 (a Pi 5 needs the arm64 build)"
	mkdir -p "$APP_DIR"
	install -m 0755 "$f" "$BIN.new"
	mv -f "$BIN.new" "$BIN"
	basename "$f" | sed 's/^LightingNetworkTools-//; s/^LuminexCommission-//; s/-linux-arm64$//' >"$APP_DIR/VERSION"
	rm -rf "$tmp"
	say "Installed Lighting Network Tools $(cat "$APP_DIR/VERSION") at $BIN"
}

write_service() {
	local user="$1"
	cat >"/etc/systemd/system/$SERVICE.service" <<EOF
[Unit]
Description=Lighting Network Tools
After=network-online.target
Wants=network-online.target

[Service]
User=$user
ExecStart=$BIN --no-open --port $PORT
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
	systemctl daemon-reload
	systemctl enable "$SERVICE" >/dev/null
}

# ───────────── the Pi's own screen ─────────────

write_screen() {
	local user="$1" home
	home="$(getent passwd "$user" | cut -d: -f6)"
	cat >/usr/local/bin/commission-screen <<EOF
#!/bin/sh
# Opens Lighting Network Tools on the desktop once the tool answers.
i=0
while [ \$i -lt 90 ] && ! curl -fs -o /dev/null http://localhost:$PORT/; do sleep 1; i=\$((i+1)); done
B=\$(command -v chromium || command -v chromium-browser)
exec "\$B" --app=http://localhost:$PORT/ --start-maximized --noerrdialogs \\
	--disable-session-crashed-bubble --password-store=basic --no-first-run
EOF
	chmod 0755 /usr/local/bin/commission-screen
	install -d -o "$user" -g "$user" "$home/.config" "$home/.config/autostart"
	cat >"$home/.config/autostart/luminex-commission.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Lighting Network Tools
Exec=/usr/local/bin/commission-screen
X-GNOME-Autostart-enabled=true
EOF
	chown "$user:$user" "$home/.config/autostart/luminex-commission.desktop"
	# A menu entry that opens the page again. The tool itself always runs as the
	# service: starting the binary a second time would run a second copy on the
	# next port (3801), with both scanning and only one holding Art-Net.
	cat >/usr/share/applications/luminex-commission.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Lighting Network Tools
Comment=Open the Lighting Network Tools page (the tool runs as a service)
Exec=/usr/local/bin/commission-screen
Icon=applications-internet
Categories=Network;
EOF
}

# ───────────── network ─────────────

# Points the commission-eth0 profile at these addresses. Other wired profiles
# stop connecting by themselves, so they can't take eth0 at boot; one that is up
# now (DHCP, maybe carrying this SSH session) stays up until the reboot. IPv6
# stays link-local: the tool uses it to reach devices that share one IPv4 address.
# Multicast (mDNS discovery, sACN) gets its own route out of eth0: with no
# gateway there is no default route, and Linux then refuses to join a multicast
# group ("setsockopt: no such device"), so the device scan fails.
set_network() {
	local gw="$1"; shift
	local addrs
	addrs="$(IFS=,; echo "$*")"
	command -v nmcli >/dev/null || die "NetworkManager (nmcli) not found; this needs Raspberry Pi OS Bookworm or later"
	local uuid type name
	while IFS=: read -r uuid type name; do
		if [ "$type" = "802-3-ethernet" ] && [ "$name" != "$CON" ]; then
			nmcli con mod "$uuid" connection.autoconnect no && say "Wired profile '$name' no longer connects at boot"
		fi
	done < <(nmcli -t -f UUID,TYPE,NAME con show)
	if ! nmcli -t -f NAME con show | grep -qx "$CON"; then
		nmcli con add type ethernet ifname "$IFACE" con-name "$CON" connection.autoconnect no >/dev/null
	fi
	nmcli con mod "$CON" connection.interface-name "$IFACE" connection.autoconnect yes \
		connection.autoconnect-priority 100 ipv4.method manual ipv4.addresses "$addrs" \
		ipv4.routes "224.0.0.0/4" ipv6.method link-local
	if [ -n "$gw" ]; then
		nmcli con mod "$CON" ipv4.gateway "$gw" ipv4.never-default no ipv4.dns "$gw"
	else
		nmcli con mod "$CON" ipv4.gateway "" ipv4.never-default yes ipv4.dns ""
	fi
	say "$IFACE: $* ${gw:+(gateway $gw)}"
}

# ───────────── commands ─────────────

cmd_setup() {
	need_root
	local ips=() gw="" pin="" tarball="" screen=1 wifi_off=0 reboot=1
	while [ $# -gt 0 ]; do
		case "$1" in
		--ip) valid_cidr "${2:-}" || die "--ip needs ADDR/PREFIX, e.g. 192.168.1.181/24"; ips+=("$2"); shift ;;
		--gateway) valid_ip "${2:-}" || die "--gateway needs an address"; gw="$2"; shift ;;
		--pin) [[ "${2:-}" =~ ^[0-9]{6}$ ]] || die "--pin needs six digits"; pin="$2"; shift ;;
		--tarball) tarball="$(realpath "${2:-}")" || die "--tarball needs a file"; shift ;;
		--no-screen) screen=0 ;;
		--wifi-off) wifi_off=1 ;;
		--no-reboot) reboot=0 ;;
		*) die "unknown option $1 (see the top of this script)" ;;
		esac
		shift
	done
	[ ${#ips[@]} -gt 0 ] || die "give at least one --ip, e.g. --ip 192.168.1.181/24 --ip 2.199.200.201/8"
	[ "$(uname -m)" = aarch64 ] || die "this needs 64-bit Raspberry Pi OS (uname -m says $(uname -m))"
	local user
	user="$(target_user)"
	say "Setting up for user '$user'"

	install_binary "$tarball"
	if [ -n "$pin" ]; then
		sudo -u "$user" -H "$BIN" --save-pin "$pin" >/dev/null
		say "Saved the PIN for other devices"
	fi
	write_service "$user"

	say "SSH and VNC on, desktop login automatic, screen blanking off"
	raspi-config nonint do_ssh 0
	raspi-config nonint do_vnc 0
	raspi-config nonint do_boot_behaviour B4
	raspi-config nonint do_blanking 1 || true
	if [ "$screen" = 1 ]; then
		write_screen "$user"
		say "The desktop opens the tool at login"
	else
		rm -f "$(getent passwd "$user" | cut -d: -f6)/.config/autostart/luminex-commission.desktop"
	fi

	# Waveshare PoE M.2 HAT+: PCIe for an NVMe drive, and full USB current (the
	# HAT's 5 V rail gives 4.5 A, but without the official 5 A supply the Pi 5
	# limits USB to 600 mA).
	local cfg=/boot/firmware/config.txt
	if [ -f "$cfg" ]; then
		grep -q '^dtparam=pciex1$' "$cfg" || printf '\n# commission-pi: Waveshare PoE M.2 HAT+\ndtparam=pciex1\n' >>"$cfg"
		grep -q '^usb_max_current_enable=1' "$cfg" || echo 'usb_max_current_enable=1' >>"$cfg"
	fi

	install -m 0755 "$(realpath "$0")" /usr/local/sbin/commission-pi 2>/dev/null || true

	set_network "$gw" "${ips[@]}"
	if [ "$wifi_off" = 1 ]; then
		# Not "nmcli radio wifi off": that would drop an SSH session over WiFi now.
		local uuid type name
		while IFS=: read -r uuid type name; do
			[ "$type" = "802-11-wireless" ] && nmcli con mod "$uuid" connection.autoconnect no &&
				say "WiFi '$name' no longer connects at boot"
		done < <(nmcli -t -f UUID,TYPE,NAME con show)
	fi

	echo
	say "Done. After the reboot:"
	local a
	for a in "${ips[@]}"; do echo "    http://${a%/*}:$PORT    (VNC and SSH on ${a%/*})"; done
	echo "    http://$(hostname).local:$PORT"
	if [ "$reboot" = 1 ]; then
		say "Rebooting in 5 s (Ctrl+C to stop)"
		sleep 5
		systemctl reboot
	else
		say "Reboot to apply the network and desktop settings: sudo reboot"
	fi
}

cmd_update() {
	need_root
	install_binary "${1:-}"
	# The binary was LuminexCommission before the rename (3 Dec 2026): point the
	# service at the new one, for the user it already runs as, and drop the old file.
	local user
	user="$(sed -n 's/^User=//p' "/etc/systemd/system/$SERVICE.service" 2>/dev/null | head -n1)"
	write_service "${user:-$(target_user)}"
	rm -f "$APP_DIR/LuminexCommission"
	systemctl restart "$SERVICE"
	say "Restarted $SERVICE"
}

cmd_ip() {
	need_root
	local ips=() gw=""
	while [ $# -gt 0 ]; do
		case "$1" in
		--gateway) valid_ip "${2:-}" || die "--gateway needs an address"; gw="$2"; shift ;;
		*) valid_cidr "$1" || die "$1 is not ADDR/PREFIX, e.g. 192.168.1.182/24"; ips+=("$1") ;;
		esac
		shift
	done
	[ ${#ips[@]} -gt 0 ] || die "usage: sudo commission-pi ip 192.168.1.182/24 2.199.200.202/8 [--gateway A.B.C.D]"
	set_network "$gw" "${ips[@]}"
	say "Applying now (an SSH or VNC session on the old address will drop)"
	nmcli con up "$CON" >/dev/null || say "eth0 has no cable: the addresses apply when it is plugged in"
}

cmd_status() {
	echo "Lighting Network Tools $(cat "$APP_DIR/VERSION" 2>/dev/null || echo '(not installed)')"
	systemctl --no-pager --lines=0 status "$SERVICE" 2>/dev/null | sed -n '1,3p' || true
	echo
	echo "eth0 addresses:"
	ip -4 -brief addr show "$IFACE" 2>/dev/null || true
	nmcli -g ipv4.addresses con show "$CON" 2>/dev/null | sed 's/^/  configured: /' || true
	echo
	echo "Log: journalctl -u $SERVICE -f"
}

case "${1:-}" in
setup) shift; cmd_setup "$@" ;;
update) shift; cmd_update "$@" ;;
ip) shift; cmd_ip "$@" ;;
status) shift; cmd_status ;;
*) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
