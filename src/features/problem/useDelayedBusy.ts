import { useEffect, useState } from "react";

// Delay visual feedback only. Command handlers always use the live debugger state.
export function useDelayedBusy(busy: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!busy) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), 200);
    return () => window.clearTimeout(timer);
  }, [busy]);
  return busy && visible;
}
