import React from "react";
import { Link } from "react-router-dom";
import { bookingBasePath } from "@/lib/bookingMount";

/**
 * Link to the home screen. On www.ofirbaby.com the home of the booking flow is
 * /booking, a page of the main site, so it needs a full page load.
 */
const HomeLink = React.forwardRef(function HomeLink(props, ref) {
  if (bookingBasePath) return <a ref={ref} href={bookingBasePath} {...props} />;
  return <Link ref={ref} to="/" {...props} />;
});

export default HomeLink;
