/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui";

import { UsageSidebar } from "./UsageSidebar";

export default Plugin.define({
  id: "usage-sidebar",
  async setup(context) {
    return context.ui.slot({
      append: "sidebar.content",
      render: (input) => <UsageSidebar context={context} sessionID={input.sessionID} />,
    });
  },
});
