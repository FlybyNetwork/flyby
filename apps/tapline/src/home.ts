import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./site.css";
import { whenMoved } from "../../moved.ts";
import { startChrome } from "./chrome.ts";
import { startPractice } from "./practice.ts";
import { startTravel } from "./travel.ts";

startChrome();
startPractice();
startTravel();
whenMoved("/market.json", () => location.reload());
