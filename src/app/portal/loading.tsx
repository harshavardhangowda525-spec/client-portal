export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Loading" className="stack" style={{ padding: "24px 16px", maxWidth: 960, margin: "0 auto" }}>
      <div className="skeleton" style={{ height: 28, width: 240 }} />
      <div className="skeleton" style={{ height: 150 }} />
      <div className="skeleton" style={{ height: 180 }} />
    </div>
  );
}
