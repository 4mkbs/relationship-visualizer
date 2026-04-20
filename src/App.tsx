import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

// Person types used across the app
type Relation = { id: number; relation: string };
type Person = { id: number; name: string; age: number; relations: Relation[] };

// --- Parsing helpers (no external libs) ---
// Extract balanced JS object literal snippets from arbitrary text
function extractObjectLiterals(input: string): string[] {
  const blocks: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false as false | '"' | "'";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const prev = i > 0 ? input[i - 1] : "";
    if (inString) {
      // end of string if not escaped
      if (ch === inString && prev !== "\\") inString = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch as '"' | "'";
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) depth--;
      if (depth === 0 && start >= 0) {
        blocks.push(input.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return blocks;
}

// Convert a JS-like object literal string to strict JSON string
function jsLikeToJson(js: string): string {
  let s = js;
  // Quote property keys: { foo: 1, bar_baz2: "x" } -> { "foo": 1, "bar_baz2": "x" }
  s = s.replace(/([,{]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
  // Normalize single-quoted strings to double-quoted with escaping
  s = s.replace(/'((?:\\.|[^'\\])*)'/g, (_m, inner) => {
    const escaped = String(inner)
      .replace(/\\/g, "\\\\")
      .replace(/\"/g, '"')
      .replace(/"/g, '\\"');
    return '"' + escaped + '"';
  });
  // Remove dangling commas before } or ]
  s = s.replace(/,\s*([}\]])/g, "$1");
  // Best-effort: remove comments // ... and /* ... */
  s = s.replace(/\/\*[^]*?\*\//g, "").replace(/(^|\n)\s*\/\/.*(?=\n|$)/g, "$1");
  return s;
}

function validatePerson(obj: any): obj is Person {
  if (!obj || typeof obj !== "object") return false;
  if (typeof obj.id !== "number" || !Number.isFinite(obj.id)) return false;
  if (typeof obj.name !== "string" || obj.name.trim() === "") return false;
  if (typeof obj.age !== "number" || !Number.isFinite(obj.age) || obj.age < 0)
    return false;
  if (!Array.isArray(obj.relations)) return false;
  for (const r of obj.relations) {
    if (!r || typeof r !== "object") return false;
    if (typeof r.id !== "number" || !Number.isFinite(r.id)) return false;
    if (typeof r.relation !== "string") return false;
  }
  return true;
}

function parseTextToPeople(text: string): Person[] {
  const chunks = extractObjectLiterals(text);
  const valid: Person[] = [];
  for (const ch of chunks) {
    try {
      const json = jsLikeToJson(ch);
      const obj = JSON.parse(json);
      if (validatePerson(obj)) valid.push(obj);
    } catch {
      // Swallow silently – invalid objects simply won't render
    }
  }
  // Deduplicate by id – last occurrence wins (most recent in text)
  const byId = new Map<number, Person>();
  for (const p of valid) byId.set(p.id, p);
  return [...byId.values()];
}

// --- Simple responsive hook ---
function useElementSize<T extends HTMLElement>(): [
  React.RefObject<T>,
  { width: number; height: number }
] {
  // Non-null assertion for the ref generic; actual value is managed by React.
  const ref = useRef<T>(null!);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setSize({ width: r.width, height: r.height });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

// --- Graph renderer ---
function GraphView({ people }: { people: Person[] }) {
  const [wrapRef, { width, height }] = useElementSize<HTMLDivElement>();

  const staticLayout = useMemo(() => {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const n = people.length;
    const cx = w / 2;
    const cy = h / 2;
    const radius = Math.max(40, Math.min(w, h) / 2 - 60);

    const minAge = people.length ? Math.min(...people.map((p) => p.age)) : 0;
    const maxAge = people.length ? Math.max(...people.map((p) => p.age)) : 100;
    const ageRange = Math.max(1, maxAge - minAge);
    const ageToR = (age: number) => 22 + ((age - minAge) / ageRange) * 26; // 22..48 px
    const ageToColor = (age: number) => {
      const t = (age - minAge) / ageRange; // 0..1
      const hue = 210 - t * 140; // bluish to greenish
      const light = 78 - t * 28;
      return `hsl(${hue} 70% ${light}%)`;
    };

    const nodes = people.map((p, i) => {
      const angle = (i / Math.max(1, n)) * Math.PI * 2 - Math.PI / 2;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;
      return { person: p, x, y, r: ageToR(p.age), fill: ageToColor(p.age) };
    });

    const byId = new Map(nodes.map((n) => [n.person.id, n] as const));
    type Edge = { from: number; to: number; label: string };
    const edges: Edge[] = [];
    for (const n of nodes) {
      for (const rel of n.person.relations) {
        if (byId.has(rel.id))
          edges.push({ from: n.person.id, to: rel.id, label: rel.relation });
      }
    }
    return { nodes, edges, w, h };
  }, [people, width, height]);

  // --- Draggable nodes ---
  const [nodes, setNodes] = useState(staticLayout.nodes);
  const [dragging, setDragging] = useState<{ id: number; dx: number; dy: number } | null>(null);

  // Reset node positions when people/layout changes
  useEffect(() => {
    setNodes(staticLayout.nodes);
  }, [staticLayout.nodes]);

  const handleMouseDown = (e: React.MouseEvent, id: number) => {
    const node = nodes.find(n => n.person.id === id);
    if (!node) return;
    e.preventDefault();
    setDragging({ id, dx: e.clientX - node.x, dy: e.clientY - node.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragging) return;
    e.preventDefault();
    setNodes(nodes => nodes.map(n => 
      n.person.id === dragging.id 
        ? { ...n, x: e.clientX - dragging.dx, y: e.clientY - dragging.dy }
        : n
    ));
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    e.preventDefault();
    setDragging(null);
  };

  // Group edges by node pair (from-to or to-from)
  const edgeGroups = useMemo(() => {
    const map = new Map<string, Array<{ from: number; to: number; label: string }>>();
    for (const e of staticLayout.edges) {
      const key = e.from < e.to ? `${e.from}-${e.to}` : `${e.to}-${e.from}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(e);
    }
    return Array.from(map.values());
  }, [staticLayout.edges]);

  return (
    <div 
      ref={wrapRef} 
      className="w-full h-full"
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
    >
      <svg width={staticLayout.w} height={staticLayout.h} className="w-full h-full">
        {/* Edges */}
        <g stroke="#9CA3AF" strokeWidth={2.5} opacity={0.9}>
          {edgeGroups.map((group, groupIdx) => {
            const e0 = group[0];
            const a = nodes.find((n) => n.person.id === e0.from)!;
            const b = nodes.find((n) => n.person.id === e0.to)!;
            // Draw the edge line once per group
            return (
              <g key={groupIdx}>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
                {group.map((e, i) => {
                  const mx = (a.x + b.x) / 2;
                  const my = (a.y + b.y) / 2;
                  const dx = b.y - a.y;
                  const dy = a.x - b.x;
                  const len = Math.sqrt(dx * dx + dy * dy) || 1;
                  // Spread labels out: e.g. -32, 0, +32 for 3 labels
                  const base = (i - (group.length - 1) / 2);
                  const offset = 32 * base;
                  const ox = mx + (dx / len) * offset;
                  const oy = my + (dy / len) * offset;
                  return (
                    <text
                      key={e.label}
                      x={ox}
                      y={oy}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      style={{
                        fontSize: 12,
                        fill: "#374151",
                        paintOrder: "stroke",
                        stroke: "white",
                        strokeWidth: 3,
                        strokeLinejoin: "round",
                      }}
                    >
                      {e.label}
                    </text>
                  );
                })}
              </g>
            );
          })}
        </g>

        {/* Nodes */}
        {nodes.map((n) => (
          <g key={n.person.id} onMouseDown={(e) => handleMouseDown(e, n.person.id)} style={{ cursor: 'grab' }}>
            <circle
              cx={n.x}
              cy={n.y}
              r={n.r}
              fill={n.fill}
              stroke="#111827"
              strokeWidth={1.5}
            />
            <text
              x={n.x}
              y={n.y - 4}
              textAnchor="middle"
              className="font-medium"
              style={{ fontSize: 12, userSelect: 'none' }}
            >
              {n.person.name}
            </text>
            <text
              x={n.x}
              y={n.y + 12}
              textAnchor="middle"
              style={{ fontSize: 11, fill: "#374151", userSelect: 'none' }}
            >
              Age {n.person.age}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

// --- App ---
const DEFAULT_TEXT = `
Welcome! You can write anything here. If a valid person object appears, it will render on the right in real-time.

// Demo people below (you can edit freely):
{
  id: 1,
  name: "Rafiq Uddin",
  age: 35,
  relations: [
    { id: 2, relation: "husband" },
    { id: 3, relation: "father" }
  ]
}

Some noise text...

{
  id: 2,
  name: 'Sabina Akter',
  age: 30,
  relations: [
    { id: 1, relation: 'wife' },
    { id: 3, relation: 'mother' }
  ]
}

{
  id: 3,
  name: "Aarif Rahman",
  age: 8,
  relations: [
    { id: 1, relation: "son" },
    { id: 2, relation: "son" }
  ],
}
`;

const App = () => {
  const [text, setText] = useState(DEFAULT_TEXT);

  // Parse in real-time. Keep it fast and quiet.
  const people = useMemo(() => parseTextToPeople(text), [text]);

  // Keep the textarea cursor responsive by not doing anything heavy here.
  useEffect(() => {
    // no-op: placeholder to emphasize real-time updates without throttling
  }, [text]);

  return (
    <div className="flex h-screen bg-gray-50">
      {/* Left: editor */}
      <div className="w-1/3 h-full border-r bg-white">
        <div className="h-full p-4 flex flex-col gap-3">
          <div className="text-sm text-gray-500">
            Type anything. Valid person objects are auto-detected.
          </div>
          <textarea
            className="flex-1 p-4 font-mono text-sm border rounded-lg outline-none focus:ring-2 focus:ring-sky-400"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="magic here..."
          />
          <div className="text-xs text-gray-500 flex items-center justify-between">
            <span>
              Detected: {people.length} person{people.length === 1 ? "" : "s"}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-sky-400" /> live
            </span>
          </div>
        </div>
      </div>

      {/* Right: graph */}
      <div className="w-2/3 h-full">
        {people.length === 0 ? (
          <div className="h-full w-full flex items-center justify-center text-gray-400">
            Start typing valid objects to see the graph ✨
          </div>
        ) : (
          <GraphView people={people} />
        )}
      </div>
    </div>
  );
};

export default App;
