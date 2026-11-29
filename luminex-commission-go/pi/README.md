# Luminex Commission on a Raspberry Pi 5

A Pi that boots straight into Luminex Commission, with fixed addresses on its wired port, and
SSH and VNC for remote access. Written for a Pi 5 with a Waveshare PoE M.2 HAT+, but any Pi 5
(or Pi 4) on 64-bit Raspberry Pi OS works the same. Used on a real Pi 5 (2 GB, Raspberry Pi OS
64-bit, Debian 13) on 29 Nov 2026: setup, the service, both fixed addresses, SSH, VNC and device
discovery. The menu entry and the multicast route were added to the script after that run.

What `commission-pi.sh setup` does:

- installs the latest Commission release (`linux-arm64`) to `/opt/luminex-commission` and runs it
  as a systemd service at boot (`--no-open`, restarts if it stops);
- logs in to the desktop automatically and opens the tool's page there, so the Pi's own screen and
  VNC both show it (that page is on `localhost`, so it needs no PIN);
- turns on SSH and VNC, and turns off screen blanking;
- gives `eth0` fixed addresses (as many as you like, e.g. one on the office network and one on the
  2.x Art-Net network), with IPv6 link-local kept, which the tool uses to fix devices that share
  an address;
- adds `dtparam=pciex1` (the HAT's M.2 slot) and `usb_max_current_enable=1` (the HAT gives 5 V
  4.5 A, but without the official 5 A supply the Pi 5 limits USB to 600 mA) to `config.txt`.

## 1. Write the card

In [Raspberry Pi Imager](https://www.raspberrypi.com/software/): device **Raspberry Pi 5**, OS
**Raspberry Pi OS (64-bit)** (the one with the desktop, needed for VNC), then edit the settings:

- hostname, e.g. `commission-pi` (the tool is then also at `http://commission-pi.local:3800`);
- a username and password: VNC and SSH sign in with these;
- WiFi only if the Pi has no wired internet for the setup (the script can stop it connecting
  afterwards). On the first real Pi the WiFi from Imager never connected; plugging it into the
  Mac and turning on Internet Sharing (System Settings → General → Sharing) for the Mac's
  network adapter gave it internet over the cable instead;
- Services: enable SSH with password authentication.

## 2. First boot, with internet

Plug the Pi's network port into anything with DHCP and internet (or use the WiFi from step 1), and
power it (PoE or USB-C). Give it a minute, then from the Mac:

```bash
scp luminex-commission-go/pi/commission-pi.sh <user>@commission-pi.local:
```

```bash
ssh <user>@commission-pi.local
```

On the Pi, bring it up to date, then run the setup with your addresses and PIN:

```bash
sudo apt update && sudo apt full-upgrade -y
```

```bash
sudo bash commission-pi.sh setup --ip 192.168.1.181/24 --ip 2.199.200.201/8 --pin 123456 --wifi-off
```

It downloads the tool, sets everything up, changes the network last and reboots. Other options:
`--gateway A.B.C.D` (leave it out on a show network with no internet), `--tarball FILE` (a release
file you copied over, for a Pi with no internet), `--no-screen` (don't open the page on the
desktop), `--no-reboot`.

## 3. After the reboot

The Pi is now only on its fixed addresses. Plug it into the show network and, from a laptop on
the same network (for example `192.168.1.50/24` or `2.0.0.50/8`):

- **The tool:** `http://192.168.1.181:3800` or `http://2.199.200.201:3800`, signing in with the PIN.
- **VNC:** [RealVNC Viewer](https://www.realvnc.com/en/connect/download/viewer/) to `192.168.1.181`,
  with the Pi's username and password. With no monitor plugged in, set the desktop size in
  `sudo raspi-config` → Display Options → VNC Resolution.
- **Other VNC viewers:** macOS Screen Sharing and Jump Desktop cannot sign in to the Pi's VNC
  server (wayvnc). It offers RealVNC's RSA-AES, VeNCrypt with TLS, and (with `relax_encryption=true`
  in `/etc/wayvnc/config`) Apple's Diffie-Hellman login, but with a 2048-bit key, and Jump hangs up
  on that. On a closed show network you can turn VNC sign-in off instead:
  `sudo sed -i 's/^enable_auth=true/enable_auth=false/' /etc/wayvnc/config`, then reboot. Anyone on
  the network then gets the Pi's desktop, and with it the tool's page without the PIN and a
  terminal with password-free `sudo`.
- **SSH:** `ssh <user>@192.168.1.181`.

The tool runs as a service all the time. Closing its window on the desktop only closes the page:
open it again from the applications menu (**Luminex Commission**) or at `http://localhost:3800`.
Don't start the `LuminexCommission` program by hand: that runs a second copy on port 3801.

On the Pi:

```bash
commission-pi status                     # version, service, addresses
journalctl -u luminex-commission -f      # the tool's log
sudo commission-pi update                # install the latest release and restart the tool
sudo commission-pi ip 192.168.1.182/24 2.199.200.202/8   # new addresses, applied at once
```

`update` downloads from GitHub, so it needs internet; `update FILE.tar.gz` installs a release file
you copied over instead.

## 4. Booting from an NVMe drive (optional)

With the drive in the HAT's M.2 slot and the Pi booted from the card (the setup already added
`dtparam=pciex1`), check it shows up with `lsblk` (as `nvme0n1`). Then set the boot order to try
NVMe after the card:

```bash
sudo rpi-eeprom-config --edit      # set BOOT_ORDER=0xf416
```

Write the drive the same way as the card (Imager on the Pi itself, or a USB M.2 enclosure on the
Mac), or copy the finished card to it with **SD Card Copier** on the Pi's desktop. Power off, take
the card out, and it boots from the drive.

## 5. Making copies

Once one Pi is set up the way you want, its card is your image. Shut the Pi down
(`sudo poweroff`), put the card in the Mac and find it:

```bash
diskutil list                        # the card, e.g. /dev/disk4 (check the size!)
```

```bash
diskutil unmountDisk /dev/disk4
```

```bash
sudo dd if=/dev/rdisk4 of=commission-pi.img bs=4m status=progress
```

Write `commission-pi.img` to new cards with Imager (**Use Custom**, and no OS customisation). The
new card must be at least as big as the original. Every copy starts on the same addresses and
hostname, so on each one change them before two are on the network together:

```bash
sudo commission-pi ip 192.168.1.182/24 2.199.200.202/8
```

```bash
sudo hostnamectl set-hostname commission-pi-2
```

## What the first real Pi showed

- Device discovery failed at first with "setsockopt: no such device": with no gateway the Pi has
  no default route, and Linux would not join the mDNS group on "any" interface. The tool now joins
  on each interface itself when that happens (since the release after 2.1.4), and the script adds a
  multicast route (`224.0.0.0/4` on eth0) as well. Sharing UDP 5353 with avahi was no problem.
- Still to check: that the HAT's fan comes on (it follows the Pi 5's own fan control, from 50 °C).
