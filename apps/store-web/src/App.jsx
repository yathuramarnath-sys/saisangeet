/**
 * store-web — customer ordering store for a Plato restaurant.
 *
 * Routes (relative to the restaurant's host):
 *   /              → choose branch (skipped when there is only one)
 *   /:branch       → menu + cart + checkout
 *   /order/:id     → live order tracking
 *   /orders        → order history
 */

import { useCallback, useEffect, useState } from "react";
import { resolveStore, loginFromWhatsAppLink } from "./api";
import { MenuPage } from "./MenuPage";
import { TrackPage, HistoryPage } from "./OrderPages";

// ── tiny router (keeps ?s= dev slug on every link) ───────────────────────────

function currentPath() {
  return window.location.pathname.replace(/\/+$/, "") || "/";
}

export function href(path) {
  return path + window.location.search;
}

export function useRouter() {
  const [path, setPath] = useState(currentPath);
  useEffect(() => {
    const onPop = () => setPath(currentPath());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const navigate = useCallback((to, { replace = false } = {}) => {
    window.history[replace ? "replaceState" : "pushState"]({}, "", href(to));
    setPath(currentPath());
    window.scrollTo(0, 0);
  }, []);
  return { path, navigate };
}

// ── screens ──────────────────────────────────────────────────────────────────

function Redirect({ to, navigate }) {
  useEffect(() => { navigate(to, { replace: true }); }, [to, navigate]);
  return null;
}

function Centered({ children }) {
  return <div className="center-screen">{children}</div>;
}

function BrandMark({ store, size = 44 }) {
  if (store.logoUrl) return <img className="brand-logo" src={store.logoUrl} alt="" width={size} height={size} />;
  return (
    <span className="brand-logo brand-initial" style={{ width: size, height: size }}>
      {(store.name || "?").trim().charAt(0).toUpperCase()}
    </span>
  );
}

/** Banner photo + short "about us" line (both optional). */
export function BrandBanner({ store }) {
  if (!store.bannerUrl && !store.description) return null;
  return (
    <div className="brand-banner">
      {store.bannerUrl && <img src={store.bannerUrl} alt="" />}
      {store.description && <p>{store.description}</p>}
    </div>
  );
}

/** Who the customer is buying from and paying (payer-payee transparency). */
export function SellerFooter({ store, branch }) {
  const s = store.seller || {};
  // FSSAI licence: the branch's own, else the business one (branch picker: show only if all share one)
  const fssai = branch ? branch.fssaiNo
    : [...new Set((store.branches || []).map(b => b.fssaiNo).filter(Boolean))].length === 1
      ? store.branches.find(b => b.fssaiNo).fssaiNo : s.fssaiNo;
  return (
    <footer className="powered seller">
      <span>
        Sold and fulfilled by <strong>{s.legalName || store.name}</strong>
        {s.gstin ? ` · GSTIN ${s.gstin}` : ""}
      </span>
      {fssai && <span className="fssai">FSSAI Lic. No. {fssai}</span>}
      <span>Payments are made to the restaurant · Ordering platform by Plato</span>
    </footer>
  );
}

function BranchPicker({ store, navigate }) {
  return (
    <div className="page">
      {store.bannerUrl && <img className="picker-banner" src={store.bannerUrl} alt="" />}
      <header className="picker-head">
        <BrandMark store={store} size={56} />
        <h1>{store.name}</h1>
        {store.description && <p className="picker-about">{store.description}</p>}
        <p>Choose a branch to see its menu</p>
      </header>
      <ul className="branch-list">
        {store.branches.map(b => (
          <li key={b.id}>
            <button type="button" className="branch-card" onClick={() => navigate(`/${b.slug}`)}>
              <span className="branch-main">
                <strong>{b.name}</strong>
                {b.address && <small>{b.address}</small>}
                <span className="branch-modes">
                  {b.pickup.enabled && <span>🛍️ Pickup</span>}
                  {b.delivery.enabled && <span>🛵 Delivery</span>}
                </span>
                {!b.openNow && b.closedReason && <small className="branch-closed">{b.closedReason}</small>}
              </span>
              <span className={`pill ${b.openNow ? "pill-open" : "pill-closed"}`}>
                {b.openNow ? "Open" : b.paused ? "Paused" : "Closed"}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <SellerFooter store={store} />
    </div>
  );
}

export function App() {
  const { path, navigate } = useRouter();
  const [store, setStore] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");   // e.g. expired WhatsApp link

  useEffect(() => {
    // Finish the WhatsApp link login first, so the menu loads the saved profile
    Promise.all([loginFromWhatsAppLink(), resolveStore()])
      .then(([login, s]) => {
        if (login?.error) setNotice(login.error);
        setStore(s);
        document.title = `${s.name} — Order Online`;
      })
      .catch(err => setError(err.message));
  }, []);

  if (error) {
    return (
      <Centered>
        <div className="empty-icon">🍽️</div>
        <h2>Store not available</h2>
        <p className="muted">{error}</p>
      </Centered>
    );
  }
  if (!store) return <Centered><span className="spinner" /></Centered>;

  if (store.branches.length === 0) {
    return (
      <Centered>
        <BrandMark store={store} size={56} />
        <h2>{store.name}</h2>
        <p className="muted">Online ordering is not available right now.</p>
      </Centered>
    );
  }

  const parts = path.split("/").filter(Boolean);
  const withNotice = (page) => (notice
    ? <>{page}<div className="toast" role="status" onClick={() => setNotice("")}>{notice}</div></>
    : page);

  if (parts[0] === "order" && parts[1]) {
    return <TrackPage store={store} orderId={parts[1]} navigate={navigate} />;
  }
  if (parts[0] === "orders") {
    return <HistoryPage store={store} navigate={navigate} />;
  }
  if (parts[0]) {
    const branch = store.branches.find(b => b.slug === parts[0]);
    if (!branch) {
      return (
        <Centered>
          <h2>Branch not found</h2>
          <button type="button" className="btn btn-primary" onClick={() => navigate("/")}>See all branches</button>
        </Centered>
      );
    }
    return withNotice(<MenuPage key={branch.slug} store={store} branch={branch} navigate={navigate} />);
  }
  if (store.branches.length === 1) {
    return <Redirect to={`/${store.branches[0].slug}`} navigate={navigate} />;
  }
  return withNotice(<BranchPicker store={store} navigate={navigate} />);
}

export { BrandMark };
