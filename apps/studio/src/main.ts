import "@milkdown/crepe/theme/common/style.css";
import "katex/dist/katex.min.css";
import "./styles/app.css";

import { createApp } from "vue";
import App from "./App.vue";

if (/mac/i.test(navigator.userAgent)) {
  document.documentElement.classList.add("platform-mac");
}

createApp(App).mount("#app");
