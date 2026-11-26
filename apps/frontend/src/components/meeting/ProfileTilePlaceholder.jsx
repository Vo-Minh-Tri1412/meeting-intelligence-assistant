import UserAvatar from "../shell/UserAvatar";
import { luminance } from "../../lib/avatarImage";
import "./ProfileTilePlaceholder.css";

/**
 * Camera-off look of a meeting tile: the person's avatar on their profile colour
 * (both set in the profile card). `children` is an optional status line under the avatar.
 */
export default function ProfileTilePlaceholder({ email, name, profile, children }) {
  const color = profile?.profileColor;
  return (
    <div className={`video-tile-placeholder ${color ? "has-profile-color" : ""} ${color && luminance(color) > 0.45 ? "is-light" : ""}`}
      style={color ? { "--tile-color": color } : undefined}>
      <UserAvatar email={email} name={name} avatarVersion={profile?.avatarVersion} profileColor={color}
        size={72} className="video-tile-avatar" />
      {children ? <span className="video-tile-status">{children}</span> : null}
    </div>
  );
}
