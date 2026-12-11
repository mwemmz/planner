import { useState } from "react";
import * as RTabs from "@radix-ui/react-tabs";

// Today and goal tabs. Radix gives proper roles, arrow keys, Home/End and focus handling.
export default function Tabs({ api, kind, value, items, label }) {
  const [val, setVal] = useState(value);
  return (
    <RTabs.Root value={val} onValueChange={(v) => { setVal(v); api.setTab(kind, v); }}>
      <RTabs.List className="seg" aria-label={label}>
        {items.map(([k, n]) => <RTabs.Trigger key={k} value={k} className={val === k ? "on" : ""}>{n}</RTabs.Trigger>)}
      </RTabs.List>
    </RTabs.Root>
  );
}
