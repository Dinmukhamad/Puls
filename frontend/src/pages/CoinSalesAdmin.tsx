import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { ORDER_STATUS, bonusPercent, coinsApi, tenge, type CoinOrderStatus, type CoinPackage } from "../api/coins";
import { configurationError } from "../api/configuration";
import { Sheet } from "../components/Sheet";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ErrorState, Pagination, RowsSkeleton, Select } from "../components/ui";
import { coins, dateTime } from "../utils/format";
import "./coins.css";

const STATUSES: { value: CoinOrderStatus | ""; label: string }[] = [
  { value: "", label: "Все оплаты" }, { value: "paid", label: "Оплаченные" },
  { value: "pending", label: "Ждут оплаты" }, { value: "failed", label: "Не оплаченные" },
];

/**
 * Coins bought for money (docs/COIN_PURCHASE.md), the head's side of «Экономика коинов»:
 * the packages on sale with their prices and volume discounts, and the operators' payments.
 */
export function CoinSalesAdmin({ rate = 5 }: { rate?: number }) {
  const [editing, setEditing] = useState<CoinPackage | "new" | null>(null);
  const packages = useQuery({ queryKey: ["coin-packages"], queryFn: coinsApi.packages });
  return <>
    <Card title="Пакеты коинов" subtitle="Что операторы могут купить за деньги. Выгода считается от курса экономики." action={<Button size="s" variant="primary" onClick={() => setEditing("new")}>Добавить пакет</Button>} padded={false}>
      {packages.isLoading && <RowsSkeleton rows={3} />}
      {packages.isError && <ErrorState error={packages.error} onRetry={() => packages.refetch()} />}
      {packages.data && (packages.data.length === 0 ? <EmptyState title="Пакетов нет" hint="Добавьте первый пакет, чтобы операторы могли купить коины." /> :
        <div className="table-wrap"><table className="table coins-admin-table">
          <thead><tr><th>Пакет</th><th className="num">Коинов</th><th className="num">Цена</th><th className="num">₸ за коин</th><th className="num">Выгода</th><th>Статус</th><th><span className="sr-only">Действия</span></th></tr></thead>
          <tbody>{packages.data.map((p) => <tr key={p.id}>
            <td><strong>{p.title}</strong><div className="small secondary">{p.code}</div></td>
            <td className="num">{coins(p.coins)}</td>
            <td className="num">{tenge(p.price_tenge)}</td>
            <td className="num">{(p.price_tenge / p.coins).toLocaleString("ru-RU", { maximumFractionDigits: 2 })}</td>
            <td className="num">{bonusPercent(p, rate) > 0 ? `+${bonusPercent(p, rate)}%` : "—"}</td>
            <td>{p.is_active ? <Badge tone="success">В продаже</Badge> : <Badge>Скрыт</Badge>}</td>
            <td><div className="coins-admin-actions"><Button size="s" onClick={() => setEditing(p)}>Изменить</Button></div></td>
          </tr>)}</tbody>
        </table></div>)}
    </Card>
    <CoinPayments />
    {editing && <PackageSheet item={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
  </>;
}

function CoinPayments() {
  const [status, setStatus] = useState<CoinOrderStatus | "">("");
  const [page, setPage] = useState(1);
  const orders = useQuery({ queryKey: ["coin-orders", status, page], queryFn: () => coinsApi.orders({ page, status }) });
  return <Card title="Оплаты коинов" subtitle="Подтверждённые платежи зачислены автоматически" action={<Select aria-label="Статус оплат" value={status} options={STATUSES} onChange={(value) => { setStatus(value as CoinOrderStatus | ""); setPage(1); }} />} padded={false}>
    {orders.isLoading && <RowsSkeleton rows={4} />}
    {orders.isError && <ErrorState error={orders.error} onRetry={() => orders.refetch()} />}
    {orders.data && (orders.data.items.length === 0 ? <EmptyState title="Оплат пока нет" hint="Здесь появятся покупки коинов операторами." /> : <>
      <div className="table-wrap"><table className="table coins-admin-table">
        <thead><tr><th>Дата</th><th>Оператор</th><th className="num">Коинов</th><th className="num">Сумма</th><th>Статус</th><th>Платёж</th></tr></thead>
        <tbody>{orders.data.items.map((o) => <tr key={o.id}>
          <td className="secondary">{dateTime(o.created_at)}</td>
          <td>{o.full_name}</td>
          <td className="num">{coins(o.coins)}</td>
          <td className="num">{tenge(o.amount_tenge)}</td>
          <td><Badge tone={ORDER_STATUS[o.status].tone}>{ORDER_STATUS[o.status].label}</Badge>{o.testing && <span className="small secondary"> · {o.provider === "demo" ? "демо" : "тест"}, без денег</span>}{o.failure_reason && <div className="small secondary">{o.failure_reason}</div>}</td>
          <td className="small secondary">{o.provider_payment_id ? `№ ${o.provider_payment_id}` : "—"}</td>
        </tr>)}</tbody>
      </table></div>
      <Pagination page={page} size={20} total={orders.data.total} onChange={setPage} />
    </>)}
  </Card>;
}

function PackageSheet({ item, onClose }: { item: CoinPackage | null; onClose: () => void }) {
  const client = useQueryClient(); const toast = useToast();
  const [code, setCode] = useState(item?.code ?? "");
  const [title, setTitle] = useState(item?.title ?? "");
  const [amount, setAmount] = useState(String(item?.coins ?? ""));
  const [price, setPrice] = useState(String(item?.price_tenge ?? ""));
  const [sort, setSort] = useState(String(item?.sort_order ?? 100));
  const [active, setActive] = useState(item?.is_active ?? true);
  const save = useMutation({
    mutationFn: () => {
      const data = { title: title.trim(), coins: Number(amount), price_tenge: Number(price), sort_order: Number(sort), is_active: active };
      return item ? coinsApi.updatePackage(item.id, data) : coinsApi.createPackage({ ...data, code: code.trim() });
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["coin-packages"] }); void client.invalidateQueries({ queryKey: ["coin-shop"] });
      toast.success("Пакет сохранён"); onClose();
    },
  });
  function submit(e: FormEvent) { e.preventDefault(); if (!save.isPending) save.mutate(); }
  return <Sheet title={item ? "Изменить пакет" : "Новый пакет коинов"} subtitle="Начатые заказы оплачиваются по прежней цене" onClose={() => { if (!save.isPending) onClose(); }}
    footer={<><Button disabled={save.isPending} onClick={onClose}>Отмена</Button><Button type="submit" form="coin-package-form" variant="primary" disabled={save.isPending}>{save.isPending ? "Сохраняем…" : "Сохранить пакет"}</Button></>}>
    <form id="coin-package-form" onSubmit={submit} className="stack">
      {save.isError && <p className="configuration-error" role="alert">{configurationError(save.error)}</p>}
      {!item && <label className="field"><span className="field__label">Код</span><input className="input" required minLength={2} maxLength={64} pattern="[a-z0-9_]+" placeholder="coins_3000" value={code} onChange={(e) => setCode(e.target.value)} /><span className="muted micro">Латиница, цифры и «_». После сохранения не меняется.</span></label>}
      <label className="field"><span className="field__label">Название</span><input className="input" required maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <div className="configuration-form-grid">
        <label className="field"><span className="field__label">Коинов</span><input className="input" type="number" required min={1} step={1} value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label className="field"><span className="field__label">Цена, ₸</span><input className="input" type="number" required min={1} step={1} value={price} onChange={(e) => setPrice(e.target.value)} /></label>
      </div>
      <label className="field"><span className="field__label">Порядок на витрине</span><input className="input" type="number" required min={0} step={1} value={sort} onChange={(e) => setSort(e.target.value)} /></label>
      <label className="configuration-toggle"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /><span><strong>В продаже</strong><span>Операторы видят пакет на странице «Купить коины».</span></span></label>
    </form>
  </Sheet>;
}
