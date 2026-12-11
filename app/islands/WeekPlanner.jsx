import { useState } from "react";
import { DndContext, DragOverlay, PointerSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors } from "@dnd-kit/core";

function Chip({ it, ghost }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: it.id });
  return (
    <div ref={ghost ? undefined : setNodeRef} {...(ghost ? {} : { ...listeners, ...attributes })}
      className={"wk-chip" + (it.done ? " done" : "") + (isDragging ? " lift" : "")} style={{ "--c": it.color }}>
      <i /><span>{it.t}</span>
    </div>
  );
}

function Col({ id, title, sub, now, items, hint }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <div ref={setNodeRef} className={"wk-col" + (now ? " now" : "") + (isOver ? " over" : "")}>
      <div className="wk-h"><b>{title}</b><small>{sub}</small></div>
      {items.map((it) => <Chip key={it.id} it={it} />)}
      {!items.length && <div className="wk-empty">{hint}</div>}
    </div>
  );
}

export default function WeekPlanner({ api }) {
  const [tick, setTick] = useState(0);
  const [drag, setDrag] = useState(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
  );
  const w = api.week();
  void tick;
  const all = [...w.pool, ...w.days.flatMap((d) => d.items)];
  const onEnd = (e) => {
    setDrag(null);
    if (!e.over) return;
    const day = e.over.id === "pool" ? null : String(e.over.id);
    const it = all.find((x) => x.id === e.active.id);
    if (!it || (it.day || null) === day) return;
    api.setDay(it.id, day);
    setTick((t) => t + 1);
  };
  return (
    <DndContext sensors={sensors} onDragStart={(e) => setDrag(all.find((x) => x.id === e.active.id))} onDragEnd={onEnd} onDragCancel={() => setDrag(null)}>
      <div className="sec"><b>Plan your week</b><span className="mute small">drag a step onto a day</span></div>
      <div className="wk">
        <Col id="pool" title="Not planned" sub="due this week" items={w.pool} hint="Everything due is planned" />
        {w.days.map((d) => <Col key={d.date} id={d.date} title={d.label} sub={d.num} now={d.now} items={d.items} hint="Drop here" />)}
      </div>
      <DragOverlay dropAnimation={{ duration: 180 }}>{drag ? <Chip it={drag} ghost /> : null}</DragOverlay>
    </DndContext>
  );
}
