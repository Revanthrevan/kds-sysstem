# Smash Board

Petpooja KOTs on screen + dosa production batches + configurable production slips.

## Install on Windows (recommended)
Run `SmashBoard-Setup.exe` on the PC where Petpooja runs (64-bit Windows 10 or 11). It needs no Node.js. It asks for the printer name and an Admin PIN, then adds the KOT printer, lets the shop's other screens connect, and starts Smash Board now and with Windows.
- The program has no black window: look for its icon near the clock (Open kitchen board, Show log, Exit). It restarts by itself if it stops.
- Data is in `C:\ProgramData\SmashBoard`. Updating: run a newer `SmashBoard-Setup.exe`; orders, menu and PIN are kept. Uninstalling keeps that folder too.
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
2. Close and open Petpooja, and choose `SmashKDS` for **KOT** (not Bill). Keep the paper printer as well.
3. Send a KOT. Settings > Screens & Connection > "Last print received" says what arrived and, if it was ignored, why.

If "Automatic KOT Printing" is on, the Windows default printer must be the real paper printer, never `SmashKDS` or `kds`.

## Petpooja on another PC
On the Petpooja PC add a printer `kds`: Raw port 9100 to 192.168.1.176, driver "Generic / Text Only".
Paper KOTs still print to the Epson as before. The app only reads KOTs; it never sends to the KOT port.

## Production slip printer
Settings > Printer Configuration > add the slip printer (IP, port 9100). Use "Test connection".
Do NOT use this PC's own port 9100 (the app refuses it). Without a printer, use the "Preview only" route.
Status SENT means data was delivered, not that paper came out. UNCERTAIN means the connection dropped mid-send: check the printer before reprinting.

## Customer display (TV)
On the Android TV browser open `http://192.168.1.176:3100/display` (use the KDS PC's IP, never localhost). Shows order numbers only: Preparing / Ready to collect. Numbers show in order with a ring that shrinks to the estimated ready time (learned from your recent orders, never shows overdue), a sliding banner and a voice call. Five numbers per row and four rows show at once; more orders scroll down slowly, rest, then glide quickly back to the top. A newly ready number is scrolled into view. Edit messages and voice in Settings > Customer Display. Press OK on the TV remote once to allow sound (the same press also fills the screen).

Automatic touches on the TV (Settings > Customer Display): a welcome screen with a time-of-day greeting when there are no orders; a "New order wait: about N min" chip learned from your real pace; a number that turns ready changes in its own place on the screen (the ring fills, it turns green with a soft pulse; several at once ripple across one after another); dispatched cards dissolve while neighbours glide into the gap; changing text cross-fades; the numbers dim and "Reconnecting" shows if the PC cannot be reached; the page reloads itself when the program is restarted or updated and, when idle, about once a day; the header drifts a few pixels over hours to protect the TV panel. The wait chip can be turned off.

The voice says several numbers that turn ready together in one sentence ("Tokens 4, 5 and 9 are ready"). Pressing Announce for a number that is already waiting or being said does nothing. A second announcement waits for the first to finish; when someone is waiting, the one being said is not repeated. Settings > Customer Display has a "Test on the TV" button. The TV checks for changes every 3 seconds as well as the live feed, so a missed live message costs at most 3 seconds.

Announce from the phone: the phone only tells the kitchen PC; the sound plays on the TV. If the TV has not had its one OK press yet, it shows "Press OK on the TV remote to hear announcements" and says the waiting numbers right after the press. If the TV is a monitor on a Windows PC, run `open-tv.bat` instead: it opens the TV page full-screen with sound already allowed (nothing to press). TVs that cannot speak play a voice file made by the kitchen PC (Windows voices); if that fails the TV shows the reason for a few seconds.

TV voice check: when the program starts, the black window says "TV voice: OK" or why it does not work. `test-voice.bat` repeats the check, plays the sentence on the PC and prints each method's result. Windows voices are tried in this order: PowerShell in memory, PowerShell with a temp file, the older speech script, then eSpeak NG if you put `espeak-ng.exe` in `tools\espeak-ng\`. The TV needs one OK press per page load, not per order.

Sound: browsers keep sound off until someone presses a key or taps. Press OK on the TV remote once after opening the page. If the browser still refuses to speak, the page notices and shows "Press OK to turn on voice" again.

## Screens & Connection (Settings)
Shows this PC's address, the TV link and the kitchen-board link (each with a QR code to scan with a phone), the exact Petpooja printer settings (IP, port 9100, Raw, Generic / Text Only), and a live check: when the last order arrived, orders today, TVs and screens connected. If the PC has several addresses, pick the shop one. If the PC's address changes, the program warns on the kitchen board, on this page and in the black window, because Petpooja and the TV would still point at the old one. Give the PC a fixed address in the router (DHCP reservation) so this never happens.

## Tests
`npm test`

## Ready, Dispatch, Announce, Past orders
- When every switch of an order is on (or Mark all ready is pressed) the order is READY: it turns green on the TV and the voice calls it. It stays on the board.
- Dispatch hands it over: it leaves the board and the TV (5 second undo). If nobody presses Dispatch it is dispatched by itself after 3 minutes (Settings > Customer Display, 0 = never).
- "Announce on TV" calls the number again. "Past orders" lists the last 3 hours of dispatched orders; Recall brings one back.

## Batches and tawas
- New orders collect in an open batch that is not tied to any tawa. It fills to the normal size (12) and can stretch to the maximum (15); after that the next order goes into a new batch. Set both numbers in Settings > Tawa Configuration.
- An order stays together in the first batch it fits in. If a batch is at 12 and the next order has 4 dosas (does not fit), the board asks: put the first 3 here (the rest waits in the next batch), or wait for the next KOT to join this batch.
- Start preparing asks which tawa (1, 2, 3...). Only free tawas can be chosen, and a tawa that is not allowed to cook a dosa in the batch is refused. The batch then locks and cooks on that tawa; Complete frees the tawa.
- Move sends an order to another open batch (or a new one). Add to batch puts a waiting order in a batch when automatic assigning is off.
- Print summary works on an open batch too (the Tawa line is simply left out until a tawa is chosen).

## Who can do what
- The kitchen board opens straight away: no employee PIN. Settings open by tapping the top-right corner 7 or more times in a row, then the Admin PIN (extra taps never close the PIN box).
- Settings has a Dark / Light / Auto switch (this screen only; Auto follows the device).
- Forgot the Admin PIN? Run reset-pin.bat (works while the program is running).
- TV voice: pressing Ready does not speak. Only the Announce button speaks, unless Settings > Customer Display > Voice > "Also announce by itself when marked Ready" is on. Speed is set there too. Numbers announced together are said in one sentence, one by one.
- Admin: tap the top-right corner 7 times, enter the admin PIN. Settings open. Press Done (or leave Settings, or wait 5 minutes without touching) and the screen is an employee screen again. Admin access is never kept after a reload.
- Settings > Access & PINs: choose what the employee login may also do (menu, tawas on/off, TV messages) and change the Employee and Admin PINs.
- Many dispatches at once show one grouped message ("4 orders dispatched · Undo last") instead of a pile of pop-ups.

## Printing the production slip
The Print button prints the SUMMARY: how many of each dosa the batch needs. It never reprints the original Petpooja KOT. Settings > Printer Configuration has a switch, "Allow printing order details". Off (default): only the summary can be printed. On: the Print window adds "What to print" with Summary, Order details (token by token, with notes) and Summary + order details. Only the admin can change the switch.

## New orders on the TV
A number appears on the TV as soon as the KOT arrives from Petpooja. It does not wait for a tawa: moving it to a tawa (or the automatic assignment) only affects the kitchen's production lanes. Items that are not in the menu yet show under "Waiting for a tawa: Not in the menu yet" until you press + and add them (tick no tawa = any tawa), but their order is still on the TV.

## Batches (how orders are grouped)
- New orders join the open batch by themselves up to 12 dosas. Above 12 the board asks: prepare the batch now, put the first dosas of the next order into it (up to 15), or wait for the next KOT. It asks again when you press Start preparing.
- With one active tawa, Start preparing starts on that tawa (no tawa question). With several, tap the tawa. A busy tawa can be chosen too.
- Start preparing asks "Are the earlier orders ready?". Yes finishes the batch on that tawa and marks those orders ready (board and TV). No keeps them; a busy tawa then cannot start the new batch.
- On a cooking batch each order has Later and Cancel. Later takes it off the tawa and puts it at the top of Waiting for a batch ("Customer asked later"); it is not assigned again until you press Add to batch. Cancel removes the order from the board and the TV; Past orders shows it as CANCELLED with Recall.

## Customer TV
- A customer who asked to wait ("Later") keeps their number on the TV, dimmed, with "On hold" and "Ask at the counter when you are ready". It has no countdown and adds nothing to anyone's waiting time. It becomes a normal "preparing" number again when the kitchen presses Add to batch.
- When more numbers than fit the screen are open, the list scrolls slowly down, stretches past the last row (like an iPhone list pulled past its end), springs back into alignment, rests, glides up, stretches slightly past the top and settles. Reduce Motion turns the stretch off.

## Kitchen screen and settings (latest)
- Settings > Kitchen Screen: columns Auto or 1 to 6. Tickets flow down each column with no rows; a new one goes to the shortest column. A column is never narrower than 250 px.
- No login anywhere on the kitchen screens. Without the admin's permission a button says "Contact Admin". If the page says the program is older than the page, close the black window and start start.bat again (the old program is still running).
- Assign waiting now works even when "assign automatically" is switched off.
- TV: no bell before announcements. Pressing Announce for several numbers (each press within about 2 seconds of the last) gives one sentence. TV styles no longer use CSS the older TV browsers lack (inset, replaceChildren, backdrop blur).

## Automatic KOT printing, TV motion, synchronized announcements (latest)
**Automatic KOT Printing** (Settings > Printer Configuration): one ON / OFF switch. ON: each KOT is printed, exactly as Petpooja sent it, on this PC's *default Windows printer* as soon as it arrives. OFF: it only shows on the board. To use another printer, set it as default in Windows (Settings > Printers & scanners). There is no Reprint button. One order is printed once only; the same print job arriving twice within 5 seconds counts as one order. Petpooja: give the KOT printer only this PC's address (port 9100, Raw, Generic / Text Only). Bills, token slips and empty test prints are ignored (saved in data\captures).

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
