function PayButton({ total }: { total: number }) {
  return (
    <button type="button" className="pay">
      Pay {total} USD
    </button>
  );
}

export function App() {
  return (
    <main>
      <h1>Checkout</h1>
      <PayButton total={42} />
    </main>
  );
}
