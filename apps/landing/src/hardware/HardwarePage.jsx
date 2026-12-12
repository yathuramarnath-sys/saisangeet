/**
 * HardwarePage — dinexpos.in/hardware
 * Certified / recommended hardware that works with Plato out of the box.
 * Data: ./catalog.js (single source of truth).
 */
import { useEffect, useRef, useState } from "react";
import { PlateLogo } from "../App.jsx";
import { CATEGORIES, SETUP_STEPS, itemsIn } from "./catalog";
import { CategoryIcon } from "./icons.jsx";
import "./hardware.css";

export function isHardwarePath(pathname) {
  return /^\/hardware\/?$/.test(pathname);
}

function Badge({ status }) {
  return status === "certified"
    ? <span className="hw-badge hw-badge-cert">✅ Certified</span>
    : <span className="hw-badge hw-badge-rec">Recommended</span>;
}

function ItemCard({ item }) {
  return (
    <article className="hw-card">
      <div className="hw-card-top">
        <span className="hw-card-icon"><CategoryIcon id={item.category} size={34} /></span>
        <Badge status={item.status} />
      </div>
      <p className="hw-brand">{item.brand}</p>
      <h3 className="hw-model">{item.model}</h3>
      <div className="hw-chips">
        {item.connection.map((c) => <span key={c} className="hw-chip">{c}</span>)}
        {item.paper    && <span className="hw-chip hw-chip-soft">{item.paper}</span>}
        {item.capacity && <span className="hw-chip hw-chip-soft">{item.capacity}</span>}
      </div>
      <ul className="hw-features">
        {item.features.map((f) => <li key={f}>{f}</li>)}
      </ul>
      <p className="hw-works">Works with: <strong>{item.worksWith.join(" · ")}</strong></p>
    </article>
  );
}

function CategorySection({ cat }) {
  const items = itemsIn(cat.id);
  return (
    <section className="hw-cat" id={cat.id}>
      <div className="hw-cat-head">
        <span className="hw-cat-icon"><CategoryIcon id={cat.id} size={30} /></span>
        <div>
          <h2>{cat.name}</h2>
          <p>{cat.blurb}</p>
        </div>
      </div>

      <div className="hw-grid">
        {items.map((it) => <ItemCard key={it.id} item={it} />)}
      </div>

      <div className="hw-cat-foot">
        <details className="hw-box">
          <summary>Set up in {SETUP_STEPS[cat.id]?.length || 0} steps</summary>
          <ol>{(SETUP_STEPS[cat.id] || []).map((s) => <li key={s}>{s}</li>)}</ol>
        </details>
        <details className="hw-box">
          <summary>Already have one? Check it has this</summary>
          <ul>{cat.spec.map((s) => <li key={s}>{s}</li>)}</ul>
        </details>
      </div>
    </section>
  );
}

export function HardwarePage() {
  const [active, setActive] = useState("all");
  document.title = "Certified Hardware — PLATO";
  // Homepage tiles link to /hardware#receipt etc. — scroll there once rendered
  // Show all sections first, then scroll once they are rendered.
  const pendingScroll = useRef("");
  const [scrollTick, setScrollTick] = useState(0);
  useEffect(() => {
    function goToHash() {
      const id = window.location.hash.slice(1);
      if (!id) return;
      pendingScroll.current = id;
      setActive("all");
      setScrollTick((n) => n + 1);
    }
    goToHash();
    window.addEventListener("hashchange", goToHash);
    return () => window.removeEventListener("hashchange", goToHash);
  }, []);
  useEffect(() => {
    const id = pendingScroll.current;
    if (!id) return;
    pendingScroll.current = "";
    document.getElementById(id)?.scrollIntoView();
  }, [scrollTick, active]);

  const shown = active === "all" ? CATEGORIES : CATEGORIES.filter((c) => c.id === active);

  return (
    <div className="hw-page">
      <header className="hw-nav">
        <a href="/" className="lp-logo">
          <span className="lp-logo-mark"><PlateLogo size={16} stroke="#fff" /></span>
          <span>PLATO</span>
        </a>
        <nav className="hw-nav-links">
          <a href="/">Home</a>
          <a href="/#pricing">Pricing</a>
          <a href="/contact">Contact</a>
          <a href="/#enroll" className="hw-nav-cta">Get a hardware quote</a>
        </nav>
      </header>

      <section className="hw-hero">
        <p className="hw-eyebrow">Plug &amp; play hardware</p>
        <h1>Hardware that works with PLATO<br />out of the box</h1>
        <p className="hw-lead">
          No searching the market, no drivers, no IT person. Pick from this list — printers, scanners,
          weighing scales and touch POS — and PLATO connects to it by itself.
        </p>
        <div className="hw-promises">
          <div><strong>Finds your printers</strong><span>Scan once — PLATO finds network printers and prints without drivers.</span></div>
          <div><strong>Survives power cuts</strong><span>Printer got a new IP? PLATO finds it again automatically.</span></div>
          <div><strong>Reads your scale</strong><span>Sticker scales and counter scales — weight goes straight into the bill.</span></div>
        </div>
        <p className="hw-legend">
          <span className="hw-badge hw-badge-cert">✅ Certified</span> tested end-to-end by the PLATO team
          <span className="hw-dot">·</span>
          <span className="hw-badge hw-badge-rec">Recommended</span> uses the standard connection PLATO supports — certification in progress
        </p>
      </section>

      <div className="hw-filter" role="tablist" aria-label="Hardware type">
        <button type="button" className={active === "all" ? "on" : ""} onClick={() => setActive("all")}>All</button>
        {CATEGORIES.map((c) => (
          <button key={c.id} type="button" className={active === c.id ? "on" : ""} onClick={() => setActive(c.id)}>
            {c.short}
          </button>
        ))}
      </div>

      <main className="hw-main">
        {shown.map((c) => <CategorySection key={c.id} cat={c} />)}
      </main>

      <section className="hw-cta">
        <h2>Want the full kit set up for you?</h2>
        <p>Tell us your outlet type — we suggest the right hardware, give you a quote and set everything up with PLATO.</p>
        <a href="/#enroll" className="hw-cta-btn">Get a hardware quote</a>
        <p className="hw-cta-note">Have different hardware? Most standard receipt printers, scanners and scales work too — our support team will help you connect it.</p>
      </section>

      <footer className="hw-foot">
        © 2026 PLATO · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/contact">Contact</a>
      </footer>
    </div>
  );
}
