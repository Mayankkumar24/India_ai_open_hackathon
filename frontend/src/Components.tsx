import { useEffect, useRef, type ReactNode } from "react";
import { Utensils, X } from "lucide-react";
import { type Food, photo } from "./api";
export function Drawer({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="sheet">
        <div className="row cap">
          <h2>{title}</h2>
          <button aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function Pic({ item }: { item: Food }) {
  const n = photo(item.name);
  return (
    <div
      className={"pic p" + Math.max(n, 0)}
      style={
        n < 0
          ? {}
          : {
              backgroundImage: "url(/food.png)",
              backgroundPosition:
                (n % 3) * 50 + "% " + Math.floor(n / 3) * 50 + "%",
            }
      }
    >
      {n < 0 && <Utensils size={36} />}
    </div>
  );
}
