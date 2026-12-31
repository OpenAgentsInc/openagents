// Must stay the first import: installs Nitro globals & captures platformFetch before Effect loads.
import "./platform/globals.ts";
import { registerPlatformBridge } from "@openagentsinc/app-contracts";
import { OABridge } from "app-oabridge";
import { registerApp } from "nitro-ui-renderer";
import { installPsionicFonts } from "./ui/fonts.ts";
import { OpenAgentsApp } from "./App.tsx";

registerPlatformBridge(OABridge);
installPsionicFonts();
registerApp(OpenAgentsApp);
