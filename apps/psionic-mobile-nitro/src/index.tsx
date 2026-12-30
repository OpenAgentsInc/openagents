// Must stay the first import: installs Nitro globals & captures platformFetch before Effect loads.
import "./platform/globals.ts";
import { registerApp } from "nitro-ui-renderer";
import { PsionicCodeApp } from "./App.tsx";

registerApp(PsionicCodeApp);
