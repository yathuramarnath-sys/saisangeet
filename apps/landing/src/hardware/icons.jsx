/** Line icons for hardware categories (brand-neutral, no product photos). */
export function CategoryIcon({ id, size = 40 }) {
  const p = { width: size, height: size, viewBox: "0 0 48 48", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round" };
  switch (id) {
    case "receipt":
      return (<svg {...p}><rect x="8" y="16" width="32" height="16" rx="3"/><path d="M14 16V7h20v9"/><path d="M14 32v9h20v-9"/><path d="M18 36h12"/><circle cx="34" cy="22" r="1.4" fill="currentColor"/></svg>);
    case "label":
      return (<svg {...p}><rect x="6" y="12" width="36" height="22" rx="3"/><path d="M12 34v6h24v-6"/><path d="M12 18v10M16 18v10M19 18v10M23 18v10M27 18v10M30 18v10M35 18v10"/></svg>);
    case "scanner":
      return (<svg {...p}><path d="M10 14l14-6 8 18-8 4z"/><path d="M24 30l-4 12h8l2-10"/><path d="M6 10l4 4M4 18h5"/></svg>);
    case "scale-label":
      return (<svg {...p}><rect x="6" y="28" width="36" height="12" rx="3"/><path d="M10 28l4-10h20l4 10"/><rect x="16" y="6" width="16" height="10" rx="2"/><path d="M20 9v4M23 9v4M26 9v4M29 9v4"/></svg>);
    case "scale-live":
      return (<svg {...p}><rect x="6" y="28" width="36" height="12" rx="3"/><path d="M10 28l4-10h20l4 10"/><path d="M42 34h3v-14h-6"/><path d="M18 34h6"/></svg>);
    case "terminal":
      return (<svg {...p}><rect x="6" y="6" width="36" height="24" rx="3"/><path d="M18 30l-3 10h18l-3-10"/><path d="M12 12h10M12 17h16M12 22h8"/></svg>);
    case "drawer":
      return (<svg {...p}><rect x="6" y="18" width="36" height="20" rx="3"/><path d="M6 26h36"/><path d="M20 32h8"/><path d="M12 18v-6h24v6"/></svg>);
    default:
      return null;
  }
}

