import { useLayoutEffect } from "react";
import { useLocation } from "react-router-dom";

/** Jump to the top of the page, whichever element is the scroller. */
export function scrollPageToTop() {
  window.scrollTo(0, 0);
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
}

export default function ScrollToTop() {
  const { pathname } = useLocation();

  useLayoutEffect(() => {
    scrollPageToTop();
  }, [pathname]);

  return null;
}
