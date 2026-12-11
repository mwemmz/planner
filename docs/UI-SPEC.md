# Grand Scheme: UI concept (hand-off spec)

Status: implemented in `app/index.html` and `app/islands/`. This file is the reference for the next person or agent.

## What it is
A personal goal planner that works backwards from a big goal and a deadline:
goal -> milestones -> monthly focus -> weekly steps -> tasks -> today's single focus.
The AI assistant is called "the Scheme" (never "Claude" in the interface). It interviews the user, researches the goal, drafts a dated path and coaches daily.
User: a student in Zambia building toward AI/ML engineer plus a side software company. Private beta. Must be light and fast on cheap phones and low data.
Feel: calm, focused, premium. One thing at a time. Show little, let the user drill into a goal.

## Tech
- Cloudflare Workers: static assets, Worker API, D1, cron.
- Front end: one hand-written `app/index.html` (vanilla JS, string templates, delegated clicks on `[data-a]`). Also runs as a Claude artifact.
- React islands in `app/islands/*.jsx`, built by Vite into `public/islands` (hashed, hosted site only, loaded lazily): WeekPlanner (dnd-kit), PaceChart (Recharts), Tabs and Switch (Radix), Motion (animation), SortableJS (drag to reorder). The vanilla app leaves `<div data-island="name" data-props='{}'>`, React mounts into it, `window.GSAPI` is the bridge.
- PWA (manifest, service worker, offline shell). No Three.js or WebGL.
- Font Urbanist 500-800 (non-blocking). Icons: inline SVG.

## Design tokens (CSS variables on `html[data-skin]`)
Radius: `--rH` 30 hero, `--rC` 22 card, pills 999. Easing `cubic-bezier(.2,.9,.3,1.2)`.
Per skin: `--bg --s1 --s2 --s3 --ink --mute --line --acc --accInk --accSoft --ok --warn --navBg`.

| Skin | Mode | Key colours |
|---|---|---|
| ember (default) | dark | bg #141416, acc #ff6b1a |
| volt | dark, lime | bg #0f1010, acc #d4f53c |
| peach | dark | bg #151515, acc #f6a865 |
| cocoa | dark brown | bg #1a1310, acc #fbe38e |
| honey | light | bg #ebe9e4, acc #f5c33b |
| mint | light | bg #e6e8ea, acc #bfe6dc |
| business | light, formal, radius 14/10 | bg #f3f4f6, acc #0f766e |
| fresh | light green, soft, radius 26/24 | bg #e9f4ee, acc #1f7a55 |
| chill | light cream | bg #fffbf2, acc #ffd23f |

Themes change shapes and figures, not only colour. Each skin has a kit choosing: today figure (ring, semi gauge, tiles, stack, grid, bars, lines), hero card (notch, pill, plain, balance, ringhero, stepper), goal list (rings, carousel, blocks, score, notch, table), goal figure (gantt, route, semi, stack, grid, bars). Saved per device.
Depth: inner top highlight, layered soft shadows, mouse-follow spotlight on cards, translucent glass cards on desktop with the animated background on, corner shine on accent cards, accent gradients with glow on bars and dials, ink gradient on big numbers.
Animated background: three blurred drifting blobs. Off with Data Saver or reduced motion.
Motion: cards slide up with stagger, sheets spring open, focus headline reveals word by word, press scale, ripple and check burst, count-up numbers. All off under `prefers-reduced-motion`.

## Layout
- Phone (<700): one column, floating pill bottom nav (Today, Goals, big +, Theme), top bar, 7-day week strip.
- Tablet (700-1023): main max 880.
- Desktop (>=1024): left rail 98px, main up to 1520px. Fresh uses a wide 250px labelled floating sidebar.

## Screens
- **Today** (tabs): Now (focus hero, today's list or desktop task board, quick add, "Your day" timeline, goals), This week (drag board plus due within a week), Overview (stats, Scheme coach card, goals, desktop bento, journey maps, timeline).
- **Goals:** stat strip and auto-fit grid of goal cards.
- **Goal** (tabs): Overview, Plan (breakdown tree, drag to reorder with Undo, Work backwards form), Insights (journey map, Recharts steps vs plan), The Scheme (interview, draft path, research notes).
- **Sheets** (bottom sheet on phone, centred on desktop; dialog, focus trap, Esc, focus restore): step editor, the Scheme's draft, goal interview, theme picker, settings (AI key, account, animated background, about you, reminders), login and sign-up.
- **Empty state:** "Start with a finish line", New goal, Load my two example goals.

## Principles
One accent per skin, used as a filled accent card with dark text. Layered surfaces, generous radius, big tight numbers, small muted labels. Summary first, detail behind a tap or tab. Phone first; desktop adds the rail, boards and bento. No heavy libraries on first paint; islands load lazily. Accessible: roles, labels, focus rings, reduced motion.
