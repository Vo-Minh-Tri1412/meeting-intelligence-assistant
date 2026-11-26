import { useEffect, useState } from "react";
import { avatarSrc } from "../../service/apiCalls";
import { luminance } from "../../lib/avatarImage";
import { accountInitials } from "./accounts";
import "./profile.css";

/**
 * Round avatar: the uploaded picture when there is one, otherwise initials on the person's
 * profile colour (or the accent colour when they have none).
 */
export default function UserAvatar({ email, name, avatarVersion, profileColor, size = 36, className = "", style }) {
  const src = avatarSrc(email, avatarVersion);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  const showImage = src && !broken;
  const bg = profileColor || null;
  const text = bg ? (luminance(bg) > 0.45 ? "#1f2937" : "#ffffff") : undefined;
  return (
    <span
      className={`user-avatar ${bg ? "" : "user-avatar-accent"} ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: typeof size === "number" ? Math.max(10, Math.round(size * 0.36)) : undefined,
        background: bg || undefined,
        color: text,
        ...style,
      }}
      aria-hidden="true"
    >
      {showImage
        ? <img src={src} alt="" draggable="false" onError={() => setBroken(true)} />
        : accountInitials({ displayName: name, emailId: email })}
    </span>
  );
}
