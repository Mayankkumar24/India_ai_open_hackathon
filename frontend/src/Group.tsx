import { useEffect, useRef, useState } from "react";
import { Copy, Minus, Plus, Link, UsersRound } from "lucide-react";
import { api, type Food, type Preview, type Order } from "./api";
import { Pic } from "./Components";
type Contribution = {
  host: boolean;
  name: string;
  mine: boolean;
  subtotal: number;
  lines: {
    dish_id: string;
    name: string;
    quantity: number;
    subtotal: number;
  }[];
};
type Room = {
  id: string;
  host: boolean;
  invite?: string;
  city: string;
  revision: number;
  expires: string;
  placed: boolean;
  total: number;
  contributions: Contribution[];
};
const time = (s: string) =>
  new Date(s).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export function Group({
  food,
  city,
  done,
}: {
  food: Food[];
  city: string;
  done: () => void;
}) {
  const [invite, setInvite] = useState(
    location.hash.slice(1).startsWith("join=") ? location.hash.slice(6) : "",
  );
  const [room, setRoom] = useState<Room>();
  const [name, rename] = useState("");
  const [term, filter] = useState("");
  const [count, limit] = useState(18);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const [quote, review] = useState<Preview>();
  const [extra, challenge] = useState(false);
  const [copied, copy] = useState(false);
  const [ending, end] = useState(false);
  const version = useRef(0);
  const [id, setId] = useState<string>(
    invite ? "" : sessionStorage.groupId || "",
  );
  const base = "groups/" + id;
  function reset() {
    delete sessionStorage.groupId;
    version.current++;
    setRoom(undefined);
    setId("");
    review(undefined);
    end(false);
    setInvite("");
    rename("");
    window.history.replaceState(null, "", location.pathname + location.search);
  }
  function enter(g: Room) {
    document.querySelector("dialog")?.scrollTo({ top: 0, behavior: "smooth" });
    setInvite("");
    window.history.replaceState(null, "", location.pathname + location.search);
    sessionStorage.groupId = g.id;
    setId(g.id);
    setRoom(g);
    review(undefined);
    challenge(false);
  }
  useEffect(() => {
    if (!id || room?.placed) return;
    let alive = true;
    async function load() {
      if (busy || document.hidden) return;
      const v = version.current;
      try {
        const updated = await api<Room>(base);
        if (!alive || v !== version.current) return;
        if (room && room.revision !== updated.revision && quote) {
          review(undefined);
          fail("The group changed. Review the updated total again.");
        }
        setRoom(updated);
      } catch (e) {
        if (alive && v === version.current) fail((e as Error).message);
      }
    }
    if (!room) load();
    const timer = setInterval(load, 2200);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [id, busy, room?.revision, room?.placed, quote]);
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    version.current++;
    wait(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail((e as Error).message);
      review(undefined);
    } finally {
      wait(false);
    }
  }
  const mine = room?.contributions.find((m) => m.mine);
  const filtered = food.filter((d) =>
    (d.name + " " + d.restaurant).toLowerCase().includes(term.toLowerCase()),
  );
  const link = location.origin + location.pathname + "#join=" + room?.invite;
  function change(dish_id: string, quantity: number) {
    run(async () =>
      enter(
        await api<Room>(base + "/items", {
          dish_id,
          quantity,
          revision: room!.revision,
        }),
      ),
    );
  }
  const errorBox = error && (
    <div className="notice" role="alert">
      {error}
    </div>
  );
  if (!room)
    return (
      <>
        {errorBox}
        {id ? (
          <>
            <p>Opening your group…</p>
            <button className="outline" onClick={reset}>
              Start a new group
            </button>
          </>
        ) : (
          <>
            <div className="greeting">
              <UsersRound />
              <h2>{invite ? "You’re invited" : "Order together"}</h2>
              <p>
                Everyone picks their own dishes. The host reviews the whole cart
                and places one order.
              </p>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () =>
                  enter(
                    await api<Room>(
                      invite ? "groups/join" : "groups",
                      invite ? { name, invite } : { name },
                    ),
                  ),
                );
              }}
            >
              <label>
                Your display name
                <input
                  placeholder="Name visible to the group"
                  required
                  maxLength={28}
                  value={name}
                  onChange={(e) => rename(e.target.value)}
                />
              </label>
              <small>
                Current city · {city}. Everyone must use the same city. Others
                can see your name, dishes and subtotal.
              </small>
              <button disabled={busy || !name.trim()} className="primary">
                {invite ? "Join group" : "Create group"}
              </button>
              {invite && (
                <button type="button" className="outline" onClick={reset}>
                  Dismiss invitation
                </button>
              )}
            </form>
          </>
        )}
      </>
    );
  if (room.placed)
    return (
      <>
        <h2>Group order placed</h2>
        <p>The host can track the deliveries in Orders.</p>
        <button
          className="primary"
          onClick={() => {
            reset();
            done();
          }}
        >
          Done
        </button>
      </>
    );
  return (
    <>
      {errorBox}
      <div className="row">
        <strong>
          {room.city} · {room.contributions.length} in group
        </strong>
        <small>Until {time(room.expires)}</small>
      </div>
      {room.host && (
        <div className="invite">
          <div className="row">
            <b>
              <Link size={15} /> Invite friends
            </b>
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link);
                  copy(true);
                } catch {
                  fail("Select the invitation link below and copy it.");
                }
              }}
            >
              <Copy size={15} />
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
          <input
            aria-label="Invitation link"
            readOnly
            onFocus={(e) => e.target.select()}
            value={link}
          />
          <small>
            Anyone with the link can join for up to two hours. Share privately.
          </small>
        </div>
      )}
      {room.contributions.map((m) => (
        <div key={m.name} className="person">
          <div className="row">
            <b>
              {m.name}
              {m.host ? " · Host" : ""}
              {m.mine ? " · You" : ""}
            </b>
            <b>₹{m.subtotal}</b>
          </div>
          {!m.lines.length && <small>Choosing food…</small>}
          {m.lines.map((l) => (
            <div className="row" key={l.dish_id}>
              <span>
                {l.quantity} × {l.name} · ₹{l.subtotal}
              </span>
              {m.mine && !quote && (
                <div className="counter">
                  <button
                    aria-label={"Decrease " + l.name}
                    disabled={busy}
                    onClick={() => change(l.dish_id, l.quantity - 1)}
                  >
                    <Minus />
                  </button>
                  <button
                    aria-label={"Increase " + l.name}
                    disabled={busy}
                    onClick={() => change(l.dish_id, l.quantity + 1)}
                  >
                    <Plus />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      ))}
      <div className="row">
        <h2>Group total</h2>
        <h2>₹{room.total}</h2>
      </div>
      {quote ? (
        <>
          <div className="receipt">
            <b>Deliver to {quote.cart.address}</b>
            {quote.cart.groups.map((g) => (
              <div key={g.restaurant_id} className="row">
                <span>
                  {g.restaurant_name} · {g.eta_minutes} min
                </span>
                <span>₹{g.subtotal}</span>
              </div>
            ))}
            <small>Approval expires at {time(quote.expires_at)}</small>
          </div>
          {extra && <p>Over ₹2,000. Confirm again to finish checkout.</p>}
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const placed = await api<Order & Preview>(base + "/place", {
                  confirmation_id: quote.confirmation_id,
                });
                if (placed.status === "EXTRA_CONFIRMATION_REQUIRED") {
                  challenge(true);
                  review(placed);
                } else {
                  reset();
                  done();
                }
              })
            }
          >
            {extra
              ? "Confirm again"
              : quote.requires_extra_confirmation
                ? "Confirm total"
                : "Place group order"}{" "}
            · ₹{quote.cart.total}
          </button>
          <button className="outline" onClick={() => review(undefined)}>
            Edit group
          </button>
        </>
      ) : (
        <>
          {room.host && room.total > 0 && (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const p = await api<Preview>(base + "/preview", {});
                  if (p.cart.revision !== room.revision)
                    throw Error("The group changed. Review again.");
                  review(p);
                  challenge(false);
                })
              }
            >
              Review group order
            </button>
          )}
          <label>
            Find dishes
            <input
              placeholder="Search the menu"
              value={term}
              onChange={(e) => {
                filter(e.target.value);
                limit(18);
              }}
            />
          </label>
          <small>
            Both your preferences and the host’s restrictions apply. Your
            personal cart stays separate.
          </small>
          {filtered.slice(0, count).map((d) => (
            <div className="line" key={d.id}>
              <Pic item={d} />
              <div>
                <b>{d.name}</b>
                <small>
                  {d.restaurant} · ₹{d.price}
                </small>
                <small>
                  Allergens · {d.allergens.join(", ") || "None listed"}
                </small>
              </div>
              <button
                className="outline"
                disabled={busy}
                aria-label={"Add " + d.name}
                onClick={() =>
                  change(
                    d.id,
                    (mine?.lines.find((l) => l.dish_id === d.id)?.quantity ??
                      0) + 1,
                  )
                }
              >
                <Plus size={17} />
              </button>
            </div>
          ))}
          {!filtered.length && <p>No matches. Try a different dish.</p>}
          {count < filtered.length && (
            <button className="outline" onClick={() => limit(count + 18)}>
              Show more dishes
            </button>
          )}
        </>
      )}
      <div className="groupEnd">
        {ending ? (
          <div className="row">
            <button onClick={() => end(false)}>Keep group</button>
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api(base + (room.host ? "/close" : "/leave"), {});
                  reset();
                })
              }
            >
              {room.host ? "Yes, close for everyone" : "Yes, remove my items"}
            </button>
          </div>
        ) : (
          <button onClick={() => end(true)}>
            {room.host ? "Close group" : "Leave group"}
          </button>
        )}
      </div>
    </>
  );
}
