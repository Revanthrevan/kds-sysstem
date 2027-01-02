# Smash Board

Petpooja KOTs on screen + a column for each tawa + configurable production slips.

## Install on Windows (recommended)
Run `SmashBoard-Setup.exe` on the PC where Petpooja runs (64-bit Windows 10 or 11). It needs no Node.js. It asks for the printer name and an Admin PIN, then adds the KOT printer, lets the shop's other screens connect, and starts Smash Board now and with Windows.
- The program has no black window: look for its icon near the clock (Open kitchen board, Show log, Exit). It restarts by itself if it stops.
- Data is in `C:\ProgramData\SmashBoard`. Updating: run a newer `SmashBoard-Setup.exe`; orders, menu and PIN are kept. Uninstalling keeps that folder too.
- **Two POS PCs, one board:** on the main PC choose "Main PC". On the other PC run the same installer and choose "Second POS". That PC has no board of its own: its KOT printer sends to a small program on the same PC (`src/relay.js`), which finds the main PC by itself, also after the main PC got a new address, and keeps every KOT until the main PC has confirmed it. Its icon opens the board of the main PC. It updates itself like the main PC.
- KOT does not arrive? Start menu > Smash Board > Check connection finds where it gets lost, on the main PC and on a second POS.
- Silent: `/S /PIN=123456` for the main PC, `/S /MAIN=auto` for a second POS (or `/MAIN=192.168.0.10`).
- Moving from the `start.bat` version: close the black window and choose its folder in the installer.
- Forgot the PIN: Start menu > Smash Board > Reset Admin PIN.
- Build it on Linux with `installer/build.sh`. GitHub Actions also builds it and tests it on Windows.

## Run without the installer
1. Install Node.js 24 (https://nodejs.org) on the KDS PC (192.168.1.176).
2. Double-click `start.bat`. First run prints the Admin PIN ONCE: write it down. The kitchen screens need no PIN.
3. Open http://localhost:3100 (other devices: http://192.168.1.176:3100).
4. Forgot a PIN: `reset-pin.bat`.

Data is in the `data` folder (SQLite). Back it up by copying that folder.

## Petpooja on the same PC
1. Start `start.bat`, then double-click `setup-printer.bat`. It adds a printer `SmashKDS` that sends to 127.0.0.1, port 9100, with SNMP off (so Windows does not show it as offline).
2. Close and open Petpooja, and choose `SmashKDS` for **KOT** (not Bill). In that printer's settings untick **Print without printer driver**: with it on, Petpooja sends a picture, which cannot be read. Keep the paper printer as well.
3. Send a KOT. Settings > Screens & Connection > "Last print received" says what arrived and, if it was ignored, why.

If "Automatic KOT Printing" is on, the Windows default printer must be the real paper printer, never `SmashKDS` or `kds`.

## Petpooja on another PC
Use the installer's "Second POS" (above). By hand:
On the Petpooja PC add a printer `kds`: Raw port 9100 to 192.168.1.176, driver "Generic / Text Only".
Paper KOTs still print to the Epson as before. The app only reads KOTs; it never sends to the KOT port.

## Production slip printer
Settings > Printer Configuration > add the slip printer (IP, port 9100). Use "Test connection".
Do NOT use this PC's own port 9100 (the app refuses it). Without a printer, use the "Preview only" route.
Status SENT means data was delivered, not that paper came out. UNCERTAIN means the connection dropped mid-send: check the printer before reprinting.

## Customer display (TV)
On the Android TV browser open `http://192.168.1.176:3100/display` (use the KDS PC's IP, never localhost). Shows order numbers only: Preparing / Ready to collect. Numbers show in order with a ring that shrinks to the estimated ready time (exactly the minutes set in Settings > Customer Display, counted from the moment the dosa is put on a tawa; never shows overdue), a sliding banner and a voice call. Five numbers per row and four rows show at once; more orders scroll down slowly, rest, then glide quickly back to the top. A newly ready number is scrolled into view. Edit messages and voice in Settings > Customer Display. Press OK on the TV remote once to allow sound (the same press also fills the screen).

Automatic touches on the TV (Settings > Customer Display): a welcome screen with a time-of-day greeting when there are no orders; a "New order wait: about N min" chip from the same minutes and the free places on the tawas; a number that turns ready changes in its own place on the screen (the ring fills, it turns green with a soft pulse; several at once ripple across one after another); dispatched cards dissolve while neighbours glide into the gap; changing text cross-fades; the numbers dim and "Reconnecting" shows if the PC cannot be reached; the page reloads itself when the program is restarted or updated and, when idle, about once a day; the header drifts a few pixels over hours to protect the TV panel. The wait chip can be turned off.

The voice says several numbers that turn ready together in one sentence ("Tokens 4, 5 and 9 are ready"). Pressing Announce for a number that is already waiting or being said does nothing. A second announcement waits for the first to finish; when someone is waiting, the one being said is not repeated. Settings > Customer Display has a "Test on the TV" button. The TV checks for changes every 3 seconds as well as the live feed, so a missed live message costs at most 3 seconds.

Announce from the phone: the phone only tells the kitchen PC; the sound plays on the TV. If the TV has not had its one OK press yet, it shows "Press OK on the TV remote to hear announcements" and says the waiting numbers right after the press. If the TV is a monitor on a Windows PC, run `open-tv.bat` instead: it opens the TV page full-screen with sound already allowed (nothing to press). TVs that cannot speak play a voice file made by the kitchen PC (Windows voices); if that fails the TV shows the reason for a few seconds.

TV voice check: when the program starts, the black window says "TV voice: OK" or why it does not work. `test-voice.bat` repeats the check, plays the sentence on the PC and prints each method's result. Windows voices are tried in this order: PowerShell in memory, PowerShell with a temp file, the older speech script, then eSpeak NG if you put `espeak-ng.exe` in `tools\espeak-ng\`. The TV needs one OK press per page load, not per order.

Sound: browsers keep sound off until someone presses a key or taps. Press OK on the TV remote once after opening the page. If the browser still refuses to speak, the page notices and shows "Press OK to turn on voice" again.

## Screens & Connection (Settings)
Shows this PC's address, the TV link and the kitchen-board link (each with a QR code to scan with a phone), the exact Petpooja printer settings (IP, port 9100, Raw, Generic / Text Only), and a live check: when the last order arrived, orders today, TVs and screens connected. If the PC has several addresses, pick the shop one. If the PC's address changes, the program warns on the kitchen board, on this page and in the black window, because Petpooja and the TV would still point at the old one. Give the PC a fixed address in the router (DHCP reservation) so this never happens.

## Tests
`npm test`

## Ready, Dispatch, Announce, Past orders
- When every dosa of an order is ready the order is READY: it turns green on the TV and stays in the Dispatch column.
- Dispatch hands it over: it leaves the board and the TV (5 second undo). If nobody presses Dispatch it is dispatched by itself after 3 minutes (Settings > Customer Display, 0 = never).
- The bell (🔔) calls the number again. "Past orders" lists the last 3 hours of dispatched orders; Recall brings one back.

## The board: New orders > Tawa > Dispatch
One column for new orders, one for each tawa that is on (Settings > Tawa Configuration), one for Dispatch.
- **New orders**: every KOT from all POS, oldest first. **Tawa 1 →** puts those dosas on that tawa, at any time, also while it is already cooking (dosas made extra). A KOT with dosas for two tawas gets a button for each. A line moves whole: 20 Masala are not split.
- **Which tawa makes which dosa** is set by tapping in Settings > Tawa Configuration. A dosa with one tawa needs one tap; a dosa with none chosen, or not in the menu yet, shows a button for every tawa.
- **Tawa columns**: each dosa type of each KOT has its own **READY**. **↩** sends it back to New orders. Under the column: how many of each dosa are on the tawa, and how many more wait in New orders.
- **Dispatch**: an order shows here from its first ready dosa. While others are missing it says what is still to come and where. **DISPATCH 1 NOW** hands out the ready part; the rest stays on its tawa and comes back here when it is ready. **DISPATCH** comes when all are ready. **↩** sends a dosa back to its tawa. 🔔 announces the number on the TV.
- Items no tawa makes (coffee: switch "Cooked on the tawa" off in the menu) turn ready with the last dosa.
- ••• on a card: **Customer will wait** takes the order off the tawas until **Cook now**; **Cancel order** removes it from the board and the TV (Past orders > Recall brings it back).
- On a phone, swipe sideways between the columns.

## Without a browser
- **Android tablet, phone, Android TV or Google TV:** install `SmashBoard.apk`. On the device open `http://<main PC>:3100/app` (Settings > Screens & Connection shows a code to scan), open the file, allow the installation. The app finds the main PC by itself and asks once: kitchen board or customer TV. It is always landscape, keeps the screen on and follows the PC if its address changes. The **Back** button shows its menu. On the first start it offers **Open and update by itself** (two Android permissions). Then, on Android 12 or newer, it installs its own new versions from the main PC when no KOT and no tap came for 30 minutes, and opens again. On older Android: Back > **Update this app**. It is always wide: on a tablet that refuses landscape the app turns the board itself. Settings > Screens & Connection shows which app version each device runs.
- **Windows:** the desktop icon opens the board in its own window. **Smash Board Customer TV** in the Start menu shows the customer screen, on the second monitor if there is one (Alt+F4 closes it). Neither needs to stay open: orders arrive as long as the icon near the clock is there.
- For developers: `android/build.sh` builds the app; raise `versionCode` first. The pages come from the main PC, so the app changes only when `android/` changes. Its signing key is not in this repository (set `KEYSTORE` and `KEYSTORE_PASSWORD`). Devices accept an update only if it is signed with the same key; with another key the old app has to be removed first.

## Updates
- The main PC looks for a new version by itself (soon after it starts, then every 3 hours) and installs it when no KOT and no tap came for 30 minutes. The board is away for about 2 minutes, then every screen reloads itself. Orders, menu, PIN and printer stay.
- Settings > Updates: the installed version, **Update now**, **Check now**, and the switch **Update by itself**. A second POS updates itself the same way.
- If a new version does not start, the old one is put back and that version is not tried again by itself.
- For developers: raise `version` in package.json and push. GitHub Actions publishes the installer as a release only after all Windows tests pass; PCs install the newest release. Whoever can push to this repository decides what runs on the shop's PC, so protect that GitHub account with two-step login.
- **Full screen** (Tools) hides the browser's bars, so more orders fit on a tablet.

## Who can do what
- The kitchen board opens straight away: no employee PIN. Settings open by tapping the top-right corner 7 or more times in a row, then the Admin PIN (extra taps never close the PIN box).
- Settings has a Dark / Light / Auto switch (this screen only; Auto follows the device).
- Forgot the Admin PIN? Run reset-pin.bat (works while the program is running).
- TV voice: pressing Ready does not speak. Only the Announce button speaks, unless Settings > Customer Display > Voice > "Also announce by itself when marked Ready" is on. Speed is set there too. Numbers announced together are said in one sentence, one by one.
- Admin: tap the top-right corner 7 times, enter the admin PIN. Settings open. Press Done (or leave Settings, or wait 5 minutes without touching) and the screen is an employee screen again. Admin access is never kept after a reload.
- Settings > Access & PINs: choose what the employee login may also do (menu, tawas on/off, TV messages) and change the Employee and Admin PINs.
- Many dispatches at once show at most 3 messages, each with its own Undo.

## Printing the production slip
Tools > Print a production slip prints the SUMMARY: how many of each dosa are on a tawa now. It never reprints the original Petpooja KOT. Settings > Printer Configuration has a switch, "Allow printing order details". Off (default): only the summary can be printed. On: the Print window adds "What to print" with Summary, Order details (token by token, with notes) and Summary + order details. Only the admin can change the switch.

## New orders on the TV
A number appears on the TV as soon as the KOT arrives from Petpooja. It does not wait for a tawa.

## Customer TV
- A customer who asked to wait ("Later") keeps their number on the TV, dimmed, with "On hold" and "Ask at the counter when you are ready". It has no countdown and adds nothing to anyone's waiting time. It becomes a normal "preparing" number again when the kitchen presses Cook now.
- When more numbers than fit the screen are open, the list scrolls slowly down, stretches past the last row (like an iPhone list pulled past its end), springs back into alignment, rests, glides up, stretches slightly past the top and settles. Reduce Motion turns the stretch off.

## Kitchen screen and settings (latest)
- No login anywhere on the kitchen screens. Without the admin's permission a button says "Contact Admin". If the page says the program is older than the page, close the black window and start start.bat again (the old program is still running).
- TV: no bell before announcements. Pressing Announce for several numbers (each press within about 2 seconds of the last) gives one sentence. TV styles no longer use CSS the older TV browsers lack (inset, replaceChildren, backdrop blur).

## Automatic KOT printing, TV motion, synchronized announcements (latest)
**Automatic KOT Printing** (Settings > Printer Configuration): one ON / OFF switch. ON: each KOT is printed, exactly as Petpooja sent it, on this PC's *default Windows printer* as soon as it arrives. OFF: it only shows on the board. To use another printer, set it as default in Windows (Settings > Printers & scanners). There is no Reprint button. One order is printed once only; the same print job arriving twice within 5 seconds counts as one order. With a second POS, its KOTs are printed on the main PC's printer too. Petpooja: give the KOT printer only this PC's address (port 9100, Raw, Generic / Text Only). Bills, token slips and empty test prints are ignored (saved in data\captures).

**Settings** has a new look: grouped cards, ON / OFF switches, a side menu on wide screens and a swipeable bar of pills on tablets.

**Customer TV motion:** cards move on springs (damping 0.8, small overshoot). A card keeps its speed if it is interrupted, status colours fade (Preparing > Almost ready > Ready), corners are continuous, a press shrinks the card in the same frame, and the bottom bar crossfades between notes.

**Announcements:** the kitchen PC decides the sentence and the start time (about 100 ms after the press) and sends the same event to every TV, so all TVs speak together. Numbers pressed while a sentence is being said are spoken together in the next sentence. Each TV uses its own installed voice for the chosen gender/language; TVs that cannot speak play the kitchen PC's voice file.

## Two order sources: KOT printer and Petpooja API (BUILD 7)

Settings > Order Source chooses where orders come from. Both are built in; only the chosen one creates orders, so nothing is doubled.
- **KOT printer** (default): Petpooja prints the KOT to this PC, as before. Automatic KOT printing copies the printed KOT byte for byte.
- **Petpooja API**: with Automatic KOT Printing ON, a KOT is drawn in Petpooja's layout (src/kotslip.js, 32 characters wide for 58 mm paper; `cols` in the kot_print setting for wider paper). Petpooja's Global API pushes `orderdetails` JSON to `POST /api/petpooja/webhook` when a bill is printed.
  - Each bill is identified by `restID:orderID`, so a repeated push is ignored and the same bill number at another outlet is a separate order.
  - Status `Cancelled` removes the open order from the board and TV.
  - Optional shared token (checked against the `token` field in the body) and an optional list of outlet IDs (`restID`) to accept.
  - The token shown on the board is `token_no` if Petpooja sends it, otherwise the bill number.
  - Petpooja must be able to reach the URL from the internet, so a public address forwarding to this PC is needed.
