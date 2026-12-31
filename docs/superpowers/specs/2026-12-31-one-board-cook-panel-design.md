# One board for two POS PCs, and a simpler cook panel

Status: approved in conversation (31 Dec 2026).

**Why.** Two POS PCs each ran their own Smash Board, so the dosa counter saw two separate order lists. In a rush the side panel had 72 buttons and hid what to cook. The cook should look once, know what to make, and tap as little as possible.

**Goals**
- Cook next: the oldest dosas (up to the normal batch size, 12), added up per dosa, with customer instructions and KOT numbers under the dosa they belong to.
- Tapping a tawa is the confirm. A cooking tawa cannot be tapped until it is marked Ready. No PIN for any of this.
- Ready marks the whole group: an order is ready only when all its dosas are cooked. Undo for a few seconds.
- Later and Cancel live on the order card. Move, Add here, Wait and Print leave the panel (printing is under Tools).
- One main PC runs Smash Board. The installer's "Second POS" choice only adds a printer that sends KOTs to the main PC, after checking the connection. It turns that PC's own Smash Board off and keeps its data.

**Not goals.** No sync between two Smash Boards. No change to paper KOTs, the customer TV or Petpooja.

**Must not happen.** A lost KOT; a customer called for half an order; a dosa hidden because no button is left to deal with it (unknown menu items, held orders, dosas a tawa may not cook, automatic grouping switched off).

**Approaches**
- Board: (a) one main PC, the other prints to it over the network - chosen, nothing to keep in sync; (b) two boards syncing - more to break; (c) cloud - needs internet.
- Panel: (a) tawa buttons in the panel - chosen, one tap; (b) Confirm and then a tawa window - two taps.
