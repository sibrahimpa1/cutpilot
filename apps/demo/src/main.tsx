import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@/app/globals.css";
import "./demo.css";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import Home from "@/app/page";
import { Workspace } from "@/components/Workspace";
import { at, standIn } from "./client";

z.config({ jitless: true }); // no generated code, the page forbids it

const path = window.location.pathname.slice(import.meta.env.BASE_URL.length).replace(/(index\.html)?\/*$/, "");
if (!path) window.history.replaceState(null, "", at(`/projects/${standIn.first}`) + window.location.search);
const id = path ? path.match(/^projects\/([^/]+)$/)?.[1] : standIn.first;

createRoot(document.getElementById("root")!).render(id ? <Workspace id={id} /> : <Home />);
