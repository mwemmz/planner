import { useState } from "react";
import * as RSwitch from "@radix-ui/react-switch";

export default function Switch({ api, kind, on, label }) {
  const [v, setV] = useState(on);
  return (
    <label className="sw">
      <RSwitch.Root className="sw-root" checked={v} onCheckedChange={(x) => { setV(x); api.setSwitch(kind, x); }}>
        <RSwitch.Thumb className="sw-thumb" />
      </RSwitch.Root>
      <span>{label}</span>
    </label>
  );
}
