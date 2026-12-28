import {useEffect, useState} from 'react';

/** The search text after a short pause, so typing does not send a request per key. */
export function useDebounced<T>(value: T, ms = 200): T {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setOut(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return out;
}
