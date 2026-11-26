import { DeviceCard } from "../components/DeviceCard";
import { NotifyDevices } from "./NotifyDevices";

/** Notifications and installing as an app for this browser, then every device that gets notifications. */
export function DeviceSection() {
  return (
    <>
      <section className="st-group">
        <p className="st-lead">The first settings belong to this browser. Your phone and your computer each have their own.</p>
        <div className="st-card st-device">
          <DeviceCard />
        </div>
      </section>
      <NotifyDevices />
    </>
  );
}
