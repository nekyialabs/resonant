import { DeviceCard } from "../components/DeviceCard";

/** Notifications and installing as an app, for the browser you're using right now. */
export function DeviceSection() {
  return (
    <section className="st-group">
      <p className="st-lead">These settings belong to this browser. Your phone and your computer each have their own.</p>
      <div className="st-card st-device">
        <DeviceCard />
      </div>
    </section>
  );
}
