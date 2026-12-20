import { startSessionTitlePlugin } from "./runtime.js";

export default {
  id: "avo.session-theme-title",
  setup(ctx) {
    return startSessionTitlePlugin(ctx);
  },
};
