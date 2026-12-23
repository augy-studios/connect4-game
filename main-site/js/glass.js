// What is liquid glass here: the header, the chat and the dialogs, which
// float over the page. The game card is content, so it stays plain.

import { startGlass } from "./glass-page.js";

startGlass({
  lens: [".topbar", ".modal", ".chat-fab", ".chat-panel"],
});
