import { DeviceCard } from "../components/DeviceCard";
import { NotifyDevices } from "./NotifyDevices";

/** Notifications and installing as an app for this browser, then every device that gets notifications. */
export function DeviceSection() {
  return (
    <>
      <section className="st-group">
        <p className="st-lead">These are for this browser only. Each device sets its own.</p>
        <div className="st-card st-device">
          <DeviceCard />
        </div>
      </section>
      <NotifyDevices />
    </>
  );
}
