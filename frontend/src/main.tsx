import { Group } from "./Group";
import { RecordVoice, Speak } from "./Voice";
import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Plus,
  Minus,
  Menu,
  X,
  Heart,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  ShoppingBag,
  MapPin,
  SlidersHorizontal,
  ArrowUp,
  UsersRound,
  Star,
  Clock3,
  Compass,
  ReceiptText,
  MessageCircle,
  LogIn,
  Trash2,
  LogOut,
  Check,
  Search,
  RefreshCw,
  UserRound,
} from "lucide-react";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/manrope";
import "./style.css";
import { Genie, Brand } from "./Art";
import {
  type Profile,
  type Food,
  type Order,
  type Cart,
  type Preview,
  api,
  catalogue,
  initial,
  limits,
  resetSession,
  diets,
  allergies,
  picks,
  photo,
  short,
} from "./api";

import { Drawer, Pic } from "./Components";
const steps = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];
const chips = [
  "🔥 Something spicy",
  "💸 Under ₹300",
  "⚡ Within 30 min",
  "🍨 Something sweet",
];
import { Reply, talk, events, type Turn } from "./Chat";
const read = (k: string) => JSON.parse(sessionStorage.getItem(k) || "[]");
function App() {
  const [user, setUser] = useState<Profile>(initial),
    [draft, edit] = useState<Profile>(initial);
  const [food, setFood] = useState<Food[]>([]),
    [cart, setCart] = useState<Cart>(),
    [preview, setPreview] = useState<Preview>(),
    [again, challenge] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]),
    [panel, open] = useState(""),
    [menu, showMenu] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [ready, start] = useState(false);
  const [saved, save] = useState<string[]>(read("saved")),
    [history, remember] = useState<Turn[][]>(read("history")),
    [thread, select] = useState(-1);
  const [message, write] = useState(""),
    [term, filter] = useState(""),
    [detail, inspect] = useState<Food>(),
    [page, move] = useState(0),
    [sarvam, setSarvam] = useState(false);
  const [suggestions, setSuggestions] = useState<{
    city: string;
    meal: string;
    condition: string;
    temperature: number | null;
    ids: string[];
  }>();
  useEffect(() => {
    if (!ready) return;
    function invite() {
      if (location.hash.startsWith("#join=")) go("Group order");
    }
    invite();
    window.addEventListener("hashchange", invite);
    api<{ sarvam: boolean }>("features")
      .then((x) => setSarvam(x.sarvam))
      .catch(() => {});
    return () => window.removeEventListener("hashchange", invite);
  }, [ready]);
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    const refresh = () =>
      api<NonNullable<typeof suggestions>>("recommendations")
        .then((r) => {
          if (alive) {
            setSuggestions(r);
            move(0);
          }
        })
        .catch(() => {
          if (alive) setSuggestions(undefined);
        });
    refresh();
    const timer = setInterval(refresh, 900000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [ready, user.city, user.diet, user.budget, user.allergens.join(",")]);

  const [request, setRequest] = useState<string | Record<string, unknown>>("");
  const [signup, register] = useState(false),
    [email, setEmail] = useState(sessionStorage.email || "");
  const lock = useRef(false);
  const turns = history[thread] ?? [];
  const highlighted = (suggestions?.ids ?? [])
    .map((id) => food.find((d) => d.id === id))
    .filter((d): d is Food => !!d);
  const seen = new Set<string>();
  const list = [
    ...highlighted.slice(0, 1),
    ...highlighted.filter((d) => photo(d.name) >= 0).slice(0, 3),
    ...highlighted,
    ...picks(food),
  ].filter((d) => {
    const name = short(d.name);
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });

  const total = cart?.items.reduce((s, d) => s + d.quantity, 0) || 0;
  const active = orders.find(
    (o) => !["DELIVERED", "CANCELLED"].includes(o.status),
  );
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Please try again.");
    } finally {
      wait(false);
      lock.current = false;
    }
  }
  async function sync() {
    const [p, c, f, o] = await Promise.all([
      api<Profile>("profile"),
      api<Cart>("cart"),
      catalogue(),
      api<{ orders: Order[] }>("orders"),
    ]);
    setUser(p);
    setCart(c);
    setFood(f);
    setOrders(o.orders);
    start(true);
  }
  function boot() {
    run(async () => {
      if (!sessionStorage.token)
        sessionStorage.token = (
          await api<{ token: string }>("eval/token", initial)
        ).token;
      await sync();
    });
  }
  useEffect(boot, []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    events(
      "orders/" + active.order_id + "/events",
      controller.signal,
      (event, order: Order) => {
        if (event === "order")
          setOrders((list) =>
            list.map((o) => (o.order_id === order.order_id ? order : o)),
          );
      },
    ).catch(() => {
      /* Normal polling remains available when the stream ends. */
    });
    return () => controller.abort();
  }, [active?.order_id]);
  useEffect(() => {
    if (ready) {
      sessionStorage.saved = JSON.stringify(saved);
      sessionStorage.history = JSON.stringify(history);
    }
  }, [saved, history, ready]);
  useEffect(() => {
    if (!ready) return;
    const refresh = async () => {
      if (lock.current || document.hidden) return;
      try {
        const [c, o] = await Promise.all([
          api<Cart>("cart"),
          api<{ orders: Order[] }>("orders"),
        ]);
        if (!lock.current) {
          setCart(c);
          setOrders(o.orders);
        }
      } catch (e) {
        fail((e as Error).message);
      }
    };
    const timer = setInterval(refresh, active ? 2500 : 12000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [ready, active?.order_id]);
  function go(name = "") {
    showMenu(false);
    filter("");
    setPreview(undefined);
    challenge(false);
    fail("");
    open(name);
    if (name === "Preferences") edit(user);
  }
  function chat(i = -1) {
    go();
    select(i);
    write("");
    move(0);
    window.scrollTo(0, 0);
  }
  function send(t: string) {
    const text = t.trim();
    if (!text || busy || !ready) return;
    if (/^(view |show |open )?(my )?(cart|orders)$/i.test(text)) {
      go(/cart/i.test(text) ? "Cart" : "Orders");
      write("");
      return;
    }
    const previous = turns.at(-1);
    const next: Turn = {
      thread: previous?.thread || crypto.randomUUID(),
      text,
      ids: [],
      answer: "",
      working: true,
      tools: [],
    };
    const render = (value: Turn) =>
      remember(
        [[...turns, value], ...history.filter((_, i) => i !== thread)].slice(
          0,
          10,
        ),
      );
    render(next);
    select(0);
    write("");
    move(0);
    window.scrollTo(0, 0);
    document.querySelector(".conversation")?.scrollTo(0, 0);
    run(async () => {
      await talk(next, previous?.preview?.receipt, render);
      await sync();
    });
  }
  function favorite(d: Food) {
    save(
      saved.includes(d.id) ? saved.filter((x) => x !== d.id) : [...saved, d.id],
    );
  }
  function mutate(path: string, body?: unknown, method?: string) {
    run(async () => {
      setCart(await api<Cart>("cart" + path, body, method));
      go("Cart");
    });
  }
  function add(d: Food, text: string | Record<string, unknown> = "") {
    mutate("/items", {
      dish_id: d.id,
      ...(typeof text === "string" ? limits(text) : text),
    });
  }
  function details(d: Food, text: string | Record<string, unknown> = "") {
    setRequest(text);
    inspect(d);
    go("Dish details");
  }
  function review() {
    run(async () => {
      setPreview(await api<Preview>("orders/preview", {}));
      challenge(false);
    });
  }
  function place() {
    run(async () => {
      const r = await api<Preview & Order>("orders", {
        confirmation_id: preview!.confirmation_id,
      });
      if (r.status === "EXTRA_CONFIRMATION_REQUIRED") {
        setPreview(r);
        challenge(true);
        return;
      }
      setOrders([r, ...orders]);
      setCart(undefined);
      go("Orders");
      setCart(await api<Cart>("cart"));
    });
  }
  const basket = preview?.cart ?? cart;
  function cancelDelivery(order: Order, restaurant_id?: string) {
    run(async () => {
      const result = await api<Order>(
        "orders/" + order.order_id + "/cancel",
        restaurant_id ? { restaurant_id } : {},
      );
      setOrders((current) =>
        current.map((x) => (x.order_id === result.order_id ? result : x)),
      );
    });
  }
  function card(d: Food, text: string | Record<string, unknown> = "") {
    return (
      <article key={d.id}>
        <button className="cardbody" onClick={() => details(d, text)}>
          <Pic item={d} />
          <div className="info">
            <strong>
              <i className={d.veg_type} />
              {typeof text === "object" ? d.name : short(d.name)}
            </strong>
            <small>{d.restaurant}</small>
            <div className="meta">
              <Star size={14} fill="currentColor" />
              {d.rating.toFixed(1)} <span>·</span>
              <Clock3 size={14} />
              {d.eta_minutes} min
            </div>
            <b>₹{d.price}</b>
          </div>
        </button>
        <button
          className={"fav " + (saved.includes(d.id) ? "liked" : "")}
          aria-label={"Save " + d.name}
          aria-pressed={saved.includes(d.id)}
          onClick={() => favorite(d)}
        >
          <Heart
            size={17}
            fill={saved.includes(d.id) ? "currentColor" : "none"}
          />
        </button>
        <button
          className="add"
          aria-label={"Add " + d.name}
          onClick={() => add(d, text)}
          disabled={busy}
        >
          <Plus size={19} />
        </button>
      </article>
    );
  }
  const [ranking, setRanking] = useState<{
    term: string;
    ids: string[];
    mode: string;
  }>();
  useEffect(() => {
    if (!ready || panel !== "Explore" || term.trim().length < 3) {
      setRanking(undefined);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api<{ ranking: { ranked_ids: string[]; used: string } }>(
        "restaurants?search_mode=hybrid&query=" +
          encodeURIComponent(term.trim().slice(0, 100)),
      )
        .then(({ ranking }) => {
          if (active)
            setRanking({ term, ids: ranking.ranked_ids, mode: ranking.used });
        })
        .catch(() => {
          if (active) setRanking(undefined);
        });
    }, 600);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    ready,
    panel,
    term,
    user.city,
    user.budget,
    user.diet,
    user.allergens.join(","),
  ]);
  const literal = food.filter((d) =>
    (d.name + " " + d.restaurant + " " + d.cuisine)
      .toLowerCase()
      .includes(term.trim().toLowerCase()),
  );
  const results = ranking?.term === term ? ranking : undefined;
  const byId = new Map(food.map((d) => [d.id, d]));
  const related = (results?.ids ?? [])
    .map((id) => byId.get(id))
    .filter((d): d is Food => !!d);
  const shown =
    panel === "Saved dishes"
      ? food.filter((d) => saved.includes(d.id))
      : results
        ? literal.length
          ? [
              ...related.filter((d) => literal.includes(d)),
              ...literal.filter((d) => !results.ids.includes(d.id)),
            ]
          : related.slice(0, 24)
        : literal;
  const notice = error && (
    <div role="alert" className="notice">
      {error}
      <button aria-label="Dismiss" onClick={() => fail("")}>
        <X size={16} />
      </button>
    </div>
  );
  const composer = (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        send(message);
      }}
    >
      <textarea
        aria-label="Food request"
        rows={2}
        placeholder="Ask Genie for a dish, cuisine, or craving…"
        value={message}
        maxLength={300}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send(message);
          }
        }}
      />
      <div className="row">
        <button
          className="prefs"
          type="button"
          onClick={() => go("Preferences")}
        >
          <SlidersHorizontal size={16} /> Preferences
        </button>
        <div className="actions">
          <RecordVoice sarvam={sarvam} write={write} fail={fail} />
          <button className="send" aria-label="Send" disabled={!ready || busy}>
            <ArrowUp size={23} />
          </button>
        </div>
      </div>
    </form>
  );
  return (
    <>
      {menu && (
        <button
          aria-label="Close navigation"
          className="mask"
          onClick={() => showMenu(false)}
        />
      )}
      <aside className={menu ? "visible" : ""}>
        <button onClick={() => chat()}>
          <Brand />
        </button>
        <button className="primary new" onClick={() => chat()}>
          <Plus size={20} />
          New chat
        </button>
        <nav>
          {(
            [
              ["Explore", Compass],
              ["Orders", ReceiptText],
              ["Group order", UsersRound],
              ["Saved dishes", Heart],
            ] as const
          ).map(([n, Icon]) => (
            <button key={n} onClick={() => go(n)}>
              <Icon />
              {n}
              {n === "Orders" && active && <span className="dot" />}
            </button>
          ))}
        </nav>
        <div className="recent">
          <small>RECENT CHATS</small>
          {history.length ? (
            history.map((h, i) => (
              <button
                key={i}
                className={i === thread ? "selected" : ""}
                onClick={() => chat(i)}
              >
                <MessageCircle size={16} />
                <span>{h[0].text}</span>
              </button>
            ))
          ) : (
            <p>Your chats will appear here.</p>
          )}
        </div>
        <button
          className="account"
          onClick={() => go(email ? "Account" : "Sign in")}
        >
          <span className="avatar">
            <UserRound size={20} />
          </span>
          <span>
            <b>{email || "Guest"}</b>
            <small>{email ? "Manage account" : "Sign in or sign up"}</small>
          </span>
          <ChevronRight size={16} />
        </button>
      </aside>
      <main>
        <header className="row">
          <div className="actions">
            <button
              className="burger"
              aria-label="Menu"
              onClick={() => showMenu(true)}
            >
              <Menu />
            </button>
            <button className="location" onClick={() => go("Preferences")}>
              <MapPin size={19} />
              {user.city}
              <ChevronDown size={16} />
            </button>
          </div>
          <div className="actions">
            {active && (
              <button className="live" onClick={() => go("Orders")}>
                <span className="dot" />
                Track order
              </button>
            )}
            <button className="bag" onClick={() => go("Cart")}>
              <ShoppingBag size={18} />
              Cart <span>{total}</span>
            </button>
          </div>
        </header>
        <section>
          {!panel && notice}
          {!ready && !busy && (
            <div className="actions">
              <button className="outline" onClick={boot}>
                <RefreshCw size={16} /> Retry
              </button>
              <button className="outline" onClick={() => go("Sign in")}>
                Sign in
              </button>
            </div>
          )}
          {!turns.length ? (
            <>
              <div className="hero">
                <Genie />
                <h1>
                  What are you <em>craving?</em>
                </h1>
                <p>Search by dish, budget or dietary needs.</p>
              </div>
              {composer}
              <div className="chips">
                {chips.map((c) => (
                  <button
                    key={c}
                    onClick={() => send(c.split(" ").slice(1).join(" "))}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <div className="row picks">
                <div>
                  <h2>
                    {suggestions
                      ? suggestions.meal + " picks"
                      : "Picks for you"}
                  </h2>
                  {suggestions && (
                    <small className="forecast">
                      {suggestions.city} ·{" "}
                      {suggestions.temperature === null ? (
                        "Based on local time"
                      ) : (
                        <>
                          {suggestions.temperature}°C · {suggestions.condition}{" "}
                          ·{" "}
                          <a
                            href="https://open-meteo.com/"
                            target="_blank"
                            rel="noreferrer"
                          >
                            Open-Meteo
                          </a>
                        </>
                      )}
                    </small>
                  )}
                </div>
                <div className="actions">
                  <button
                    aria-label="Previous picks"
                    disabled={!page}
                    onClick={() => move(Math.max(0, page - 3))}
                  >
                    <ChevronLeft />
                  </button>
                  <button
                    aria-label="More picks"
                    disabled={page + 3 >= list.length}
                    onClick={() => move(page + 3)}
                  >
                    <ChevronRight />
                  </button>
                </div>
              </div>
              <div className="cards">
                {list.slice(page, page + 3).map((d) => card(d))}
              </div>
              {!list.length && (
                <p>
                  {ready
                    ? "No available dishes. Check your preferences."
                    : "Connecting to Twiggy…"}
                </p>
              )}
            </>
          ) : (
            <>
              <div className="row">
                <h2>Genie</h2>
                <button className="outline" onClick={() => chat()}>
                  <Plus size={16} />
                  New chat
                </button>
              </div>
              <div className="conversation">
                {[...turns].reverse().map((t, i) => (
                  <div key={i}>
                    <div className="bubble">{t.text}</div>
                    <Reply
                      turn={t}
                      current={i === 0}
                      send={send}
                      orders={orders}
                      busy={busy}
                    />
                    {!t.working && t.answer && (
                      <Speak turn={t} sarvam={sarvam} fail={fail} />
                    )}
                    <div className="cards">
                      {t.ids
                        .map((id) => food.find((d) => d.id === id))
                        .filter((x): x is Food => !!x)
                        .slice(0, i ? 3 : 12)
                        .map((d) => card(d, t.rules ?? t.text))}
                    </div>
                  </div>
                ))}
              </div>
              <div className="sticky">
                {composer}
                <small>
                  Simulated orders · Only confirm a preview you’ve checked
                </small>
              </div>
            </>
          )}
        </section>
      </main>
      {panel && (
        <Drawer
          key={panel}
          title={panel === "Sign in" && signup ? "Create account" : panel}
          close={() => go()}
        >
          {notice}
          {panel === "Group order" && ready && (
            <Group
              food={food}
              city={user.city}
              done={() => {
                go("Orders");
                run(sync);
              }}
            />
          )}
          {panel === "Cart" &&
            (!cart?.items.length ? (
              <>
                <p>Your cart is empty.</p>
                <button className="primary" onClick={() => go("Explore")}>
                  Explore dishes
                </button>
              </>
            ) : (
              <>
                {basket!.groups.length > 1 && (
                  <div className="splitnote">
                    {basket!.groups.length} separate deliveries · One checkout
                  </div>
                )}
                {basket!.groups.map((g) => (
                  <div className="delivery" key={g.restaurant_id}>
                    <div className="row">
                      <b>{g.restaurant_name}</b>
                      <b>₹{g.subtotal}</b>
                    </div>
                    <small>
                      {g.eta_minutes} min · {g.dish_ids.length}{" "}
                      {g.dish_ids.length === 1 ? "dish" : "dishes"}
                    </small>
                    {basket!.items
                      .filter((d) => d.restaurant_id === g.restaurant_id)
                      .map((d) => (
                        <div className="line" key={d.id}>
                          <Pic item={d} />
                          <div>
                            <b>{d.name}</b>
                            <small>
                              ₹{d.price} × {d.quantity}
                            </small>
                          </div>
                          {!preview && (
                            <div className="counter">
                              {[-1, 1].map((n) => (
                                <button
                                  disabled={busy}
                                  aria-label={n === 1 ? "Increase" : "Decrease"}
                                  key={n}
                                  onClick={() =>
                                    mutate(
                                      "/items/" + d.id,
                                      d.quantity + n
                                        ? { quantity: d.quantity + n }
                                        : undefined,
                                      d.quantity + n ? "PATCH" : "DELETE",
                                    )
                                  }
                                >
                                  {n === 1 ? (
                                    <Plus />
                                  ) : d.quantity === 1 ? (
                                    <Trash2 />
                                  ) : (
                                    <Minus />
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                  </div>
                ))}
                <p>
                  {basket!.address} · Longest ETA {basket!.eta_minutes} min
                </p>
                <div className="row">
                  <h2>Total</h2>
                  <h2>₹{(preview?.cart || cart).total}</h2>
                  <small>
                    Order budget ₹{basket?.active_budget ?? user.budget}
                  </small>
                </div>
                {preview ? (
                  <>
                    <p>
                      {again
                        ? "This order exceeds ₹2,000. Confirm a second time to proceed."
                        : "Review your simulated order before placing it."}{" "}
                      Expires at{" "}
                      {new Date(preview.expires_at).toLocaleTimeString()}.
                    </p>
                    <button className="primary" disabled={busy} onClick={place}>
                      {again
                        ? "Confirm again"
                        : preview.requires_extra_confirmation
                          ? "Confirm high value"
                          : "Place order"}{" "}
                      · ₹{preview.cart.total}
                    </button>
                    <button className="outline" onClick={() => go("Cart")}>
                      Edit cart
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={review}
                    >
                      Review order
                    </button>
                    <button
                      className="outline"
                      onClick={() => mutate("", undefined, "DELETE")}
                    >
                      Clear cart
                    </button>
                  </>
                )}
              </>
            ))}
          {panel === "Orders" &&
            (orders.length ? (
              orders.map((o) => (
                <div className="receipt" key={o.order_id}>
                  <div className="row">
                    <b>{o.status.replaceAll("_", " ")}</b>
                    <b>₹{o.active_total}</b>
                  </div>
                  <small>{new Date(o.created_at).toLocaleString()}</small>
                  {o.active_total !== o.cart.total && (
                    <small>
                      Original ₹{o.cart.total} · Cancelled ₹
                      {o.cart.total - o.active_total}
                    </small>
                  )}
                  {o.suborders.map((g) => (
                    <div key={g.restaurant_id} className="delivery">
                      <div className="row">
                        <b>{g.restaurant_name}</b>
                        <b>₹{g.subtotal}</b>
                      </div>
                      <small>
                        {g.status.replaceAll("_", " ")} · Original ETA{" "}
                        {g.eta_minutes} min
                      </small>
                      {o.cart.items
                        .filter((d) => d.restaurant_id === g.restaurant_id)
                        .map((d) => (
                          <p key={d.id}>
                            {d.quantity} × {d.name}
                          </p>
                        ))}
                      {g.status !== "CANCELLED" && (
                        <progress
                          aria-label={g.restaurant_name}
                          max={5}
                          value={steps.indexOf(g.status) + 1}
                        />
                      )}
                      {o.suborders.length > 1 &&
                        steps.slice(0, 2).includes(g.status) && (
                          <button
                            className="outline"
                            disabled={busy}
                            onClick={() => cancelDelivery(o, g.restaurant_id)}
                          >
                            Cancel this delivery
                          </button>
                        )}
                    </div>
                  ))}
                  {o.status !== "CANCELLED" &&
                    o.suborders.every(
                      (g) =>
                        g.status === "CANCELLED" ||
                        steps.slice(0, 2).includes(g.status),
                    ) && (
                      <button
                        className="outline"
                        disabled={busy}
                        onClick={() => cancelDelivery(o)}
                      >
                        {o.suborders.length === 1
                          ? "Cancel order"
                          : "Cancel remaining deliveries"}
                      </button>
                    )}
                </div>
              ))
            ) : (
              <p>No orders yet.</p>
            ))}
          {["Explore", "Saved dishes"].includes(panel) && (
            <>
              {panel === "Explore" && (
                <label className="finder">
                  <Search size={18} />
                  <input
                    maxLength={100}
                    placeholder="Find a dish, restaurant or craving"
                    value={term}
                    onChange={(e) => filter(e.target.value)}
                  />
                </label>
              )}
              {panel === "Explore" && results && (
                <small>
                  {results.mode === "lexical"
                    ? "Keyword search"
                    : "Hybrid search"}{" "}
                  · {shown.length} results
                </small>
              )}
              {!shown.length && (
                <p>
                  {panel === "Explore"
                    ? "No dishes found."
                    : "No saved dishes available."}
                </p>
              )}
              {shown.map((d) => (
                <div key={d.id} className="line">
                  <button onClick={() => details(d)}>
                    <Pic item={d} />
                    <div>
                      <b>{d.name}</b>
                      <small>
                        {d.restaurant} · {d.eta_minutes} min
                      </small>
                      <b>₹{d.price}</b>
                    </div>
                  </button>
                  <button
                    aria-label={"Add " + d.name}
                    className="outline"
                    onClick={() => add(d)}
                  >
                    <Plus size={18} />
                  </button>
                </div>
              ))}
            </>
          )}
          {panel === "Dish details" && detail && (
            <>
              <Pic item={detail} />
              <h2>{detail.name}</h2>
              <p>
                {detail.restaurant} · {detail.rating} ★ · {detail.eta_minutes}{" "}
                min
              </p>
              <b>
                {detail.veg_type} · Spice {detail.spice_level}/5{" "}
                {detail.jain_friendly ? "· Jain friendly" : ""}
              </b>
              <p>
                Listed allergens —{" "}
                {detail.allergens.join(", ") || "None listed"}. Cross-contact
                information is unavailable.
              </p>
              <button className="primary" onClick={() => add(detail, request)}>
                Add to cart · ₹{detail.price}
              </button>
              <button className="outline" onClick={() => favorite(detail)}>
                {saved.includes(detail.id) ? "Unsave" : "Save dish"}
              </button>
            </>
          )}
          {panel === "Preferences" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                run(async () => {
                  await api("profile", draft, "PUT");
                  await sync();
                  remember([]);
                  chat();
                });
              }}
            >
              <label>
                City
                <select
                  value={draft.city}
                  onChange={(e) =>
                    edit({
                      ...draft,
                      city: e.target.value,
                      address: undefined,
                      lat: undefined,
                      lng: undefined,
                    })
                  }
                >
                  {[
                    "Bengaluru",
                    "Delhi",
                    "Mumbai",
                    "Hyderabad",
                    "Pune",
                    "Chennai",
                  ].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                Delivery address
                <input
                  value={draft.address || ""}
                  placeholder="City centre"
                  onChange={(e) =>
                    edit({
                      ...draft,
                      address: e.target.value || undefined,
                      lat: undefined,
                      lng: undefined,
                    })
                  }
                />
              </label>
              <div className="row">
                {(["lat", "lng"] as const).map((k) => (
                  <label key={k}>
                    {k === "lat" ? "Latitude" : "Longitude"}
                    <input
                      type="number"
                      step="any"
                      placeholder="Optional"
                      value={draft[k] ?? ""}
                      onChange={(e) =>
                        edit({
                          ...draft,
                          [k]:
                            e.target.value === ""
                              ? undefined
                              : e.target.valueAsNumber,
                        })
                      }
                    />
                  </label>
                ))}
              </div>
              <small>
                Enter both coordinates for delivery estimates. Otherwise we use
                the city centre.
              </small>
              <label>
                Diet
                <select
                  value={draft.diet}
                  onChange={(e) => edit({ ...draft, diet: e.target.value })}
                >
                  {Object.entries(diets).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Default budget (₹)
                <input
                  type="number"
                  required
                  min={1}
                  max={1000000}
                  value={draft.budget || ""}
                  onChange={(e) =>
                    edit({ ...draft, budget: Number(e.target.value) })
                  }
                />
              </label>
              <b>Allergens to exclude</b>
              <div className="tags">
                {allergies.map((a) => (
                  <button
                    type="button"
                    key={a}
                    aria-pressed={draft.allergens.includes(a)}
                    onClick={() =>
                      edit({
                        ...draft,
                        allergens: draft.allergens.includes(a)
                          ? draft.allergens.filter((x) => x !== a)
                          : [...draft.allergens, a],
                      })
                    }
                  >
                    {draft.allergens.includes(a) && <Check size={14} />}
                    {a.replace("_", " ")}
                  </button>
                ))}
              </div>
              <p>
                Saving replaces your profile and clears your cart and recent
                chats.
              </p>
              <button className="primary" disabled={busy}>
                Save preferences
              </button>
            </form>
          )}
          {panel === "Sign in" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const data = Object.fromEntries(new FormData(e.currentTarget));
                run(async () => {
                  const { token } = await api<{ token: string }>(
                    signup ? "auth/signup" : "auth/login",
                    signup ? { ...data, profile: user } : data,
                  );
                  resetSession();
                  sessionStorage.token = token;
                  sessionStorage.email = data.email;
                  location.reload();
                });
              }}
            >
              <label>
                Email
                <input name="email" required type="email" />
              </label>
              <label>
                Password
                <input
                  name="password"
                  type="password"
                  minLength={10}
                  maxLength={128}
                  placeholder="At least 10 characters"
                  required
                />
              </label>
              <small>
                Signing in starts a separate session. Guest carts, chats and
                saved dishes stay behind. New accounts use your current
                preferences.
              </small>
              <button className="primary" disabled={busy}>
                <LogIn size={18} />
                {signup ? "Create account" : "Sign in"}
              </button>
              <button
                type="button"
                className="outline"
                onClick={() => register(!signup)}
              >
                {signup ? "Already have an account? Sign in" : "Create account"}
              </button>
            </form>
          )}
          {panel === "Account" && (
            <>
              <b>{email}</b>
              <button className="outline" onClick={() => go("Preferences")}>
                Preferences
              </button>
              <button
                className="primary"
                onClick={() =>
                  run(async () => {
                    await api("auth/logout", {});
                    resetSession();
                    setEmail("");
                    location.reload();
                  })
                }
              >
                <LogOut size={17} />
                Sign out
              </button>
            </>
          )}
        </Drawer>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
