import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ORDER_STATUS, bonusPercent, coinsApi, tenge, type CoinOrder, type CoinShop } from "../api/coins";
import { AccessLink as Link } from "../components/AccessLink";
import { AlertIcon, CheckIcon, ClockIcon, LockIcon } from "../components/icons";
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton } from "../components/ui";
import { coins, dateTime, plural } from "../utils/format";
import "./shop.css";
import "./coins.css";

/** After the return from the payment page the order is asked about for up to two minutes. */
const WATCH_MS = 120_000;

/** «Купить коины» (docs/COIN_PURCHASE.md): a package, a summary and the payment page of Freedom Pay. */
export function CoinsPage() {
  const [params, setParams] = useSearchParams();
  const orderId = params.get("order");
  const query = useQuery({ queryKey: ["coin-shop"], queryFn: coinsApi.shop });
  const data = query.data;
  return <div className="stack coins-page">
    <div className="page-head">
      <div><h1 className="page-title">Купить коины</h1><p className="page-subtitle">Пополните баланс картой — коины придут сразу после оплаты</p></div>
      <Link hideWhenDenied className="btn btn--secondary btn--m" to="/shop">В магазин</Link>
    </div>
    {orderId && <OrderResult publicId={orderId} onClose={() => { const next = new URLSearchParams(params); next.delete("order"); setParams(next, { replace: true }); }} />}
    {query.isLoading && <Skeleton height={320} />}
    {query.isError && <ErrorState error={query.error} onRetry={() => query.refetch()} />}
    {data && !data.enabled && <Card><EmptyState title="Покупка коинов пока не подключена" hint="Её включат, когда к сайту подключат оплату картой. Коины по-прежнему можно заработать работой и обучением." /></Card>}
    {data && data.enabled && !data.can_buy && <Card><EmptyState title="Покупать коины могут только операторы" hint="У сотрудников других ролей нет кошелька для покупок." /></Card>}
    {data?.enabled && data.can_buy && <Checkout shop={data} />}
    {data && data.orders.length > 0 && <Orders orders={data.orders} />}
  </div>;
}

function Checkout({ shop }: { shop: CoinShop }) {
  const packages = shop.packages;
  const [picked, setPicked] = useState<number | null>(null);
  const selected = packages.find((p) => p.id === picked) ?? packages[Math.min(1, packages.length - 1)];
  const pay = useMutation({
    mutationFn: () => coinsApi.buy(selected!.id),
    onSuccess: (order) => { if (order.redirect_url) window.location.assign(order.redirect_url); },
  });
  if (!selected) return <Card><EmptyState title="Пакетов коинов пока нет" hint="Руководитель ещё не выставил пакеты на продажу." /></Card>;
  const busy = pay.isPending || pay.isSuccess;
  const bonus = bonusPercent(selected, shop.coin_rate_tenge);
  const demo = shop.provider === "demo";
  return <div className="coins-checkout">
    <section className="coins-choice" aria-labelledby="coins-choice-title">
      <h2 id="coins-choice-title" className="coins-step"><span aria-hidden="true">1</span>Выберите пакет</h2>
      {demo ? <p className="coins-test" role="note"><AlertIcon size={18} />Демо-оплата: деньги не списываются, настоящая карта не нужна. Коины придут на баланс.</p>
        : shop.testing && <p className="coins-test" role="note"><AlertIcon size={18} />Тестовый режим: деньги не списываются, оплата проходит тестовой картой.</p>}
      <div className="coins-packages" role="radiogroup" aria-label="Пакет коинов">
        {packages.map((p) => {
          const extra = bonusPercent(p, shop.coin_rate_tenge);
          const active = p.id === selected.id;
          return <label key={p.id} className={`coins-package${active ? " is-selected" : ""}`}>
            <input type="radio" name="coin-package" value={p.id} checked={active} disabled={busy} onChange={() => setPicked(p.id)} />
            <span className="coins-package__head"><span className="coins-package__title">{p.title}</span>{extra > 0 && <span className="coins-package__bonus">+{extra}% коинов</span>}</span>
            <span className="coins-package__coins"><span className="shop-coin" aria-hidden="true">◈</span>{coins(p.coins)}<small>{plural(p.coins, "коин", "коина", "коинов")}</small></span>
            <span className="coins-package__price">{tenge(p.price_tenge)}</span>
            <span className="coins-package__rate">{(p.price_tenge / p.coins).toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₸ за коин</span>
            <span className="coins-package__check" aria-hidden="true"><CheckIcon size={16} /></span>
          </label>;
        })}
      </div>
    </section>
    <aside className="coins-summary" aria-labelledby="coins-summary-title">
      <h2 id="coins-summary-title" className="coins-step"><span aria-hidden="true">2</span>Оплата</h2>
      <dl className="coins-summary__lines">
        <div><dt>Пакет</dt><dd>{selected.title}</dd></div>
        <div><dt>На баланс</dt><dd className="coins-summary__coins">+{coins(selected.coins)} {plural(selected.coins, "коин", "коина", "коинов")}</dd></div>
        {bonus > 0 && <div><dt>Выгода</dt><dd>+{bonus}% к базовому курсу</dd></div>}
        <div className="coins-summary__total"><dt>К оплате</dt><dd>{tenge(selected.price_tenge)}</dd></div>
      </dl>
      {pay.isError && <p className="coins-error" role="alert">{pay.error instanceof Error ? pay.error.message : "Не удалось начать оплату. Попробуйте ещё раз."}</p>}
      <Button variant="primary" size="l" block disabled={busy} onClick={() => pay.mutate()}>
        {busy ? "Открываем страницу оплаты…" : `Оплатить ${tenge(selected.price_tenge)}`}
      </Button>
      <p className="coins-secure"><LockIcon size={16} />{demo
        ? "Откроется демо-страница оплаты: данные демо-карты уже заполнены, настоящую карту вводить не нужно."
        : "Оплата картой Visa или Mastercard на защищённой странице Freedom Pay. Данные карты вводятся там и не попадают в Puls."}</p>
      <ul className="coins-facts">
        <li>Коины зачислятся сразу после подтверждения оплаты — вы вернётесь на эту страницу.</li>
        <li>Тратятся как обычные: в магазине бонусов, в городе и на ленте удачи.</li>
        <li>Не повышают уровень и не дают достижений: они считают только заработанные коины.</li>
      </ul>
    </aside>
  </div>;
}

/** The order the operator came back with from the payment page; asked about until it settles. */
function OrderResult({ publicId, onClose }: { publicId: string; onClose: () => void }) {
  const client = useQueryClient();
  const [since] = useState(() => Date.now());
  const query = useQuery({
    queryKey: ["coin-order", publicId],
    queryFn: () => coinsApi.order(publicId),
    refetchInterval: (state) => state.state.data?.status === "pending" && Date.now() - since < WATCH_MS ? 3000 : false,
  });
  const status = query.data?.status;
  useEffect(() => {
    if (!status || status === "pending") return;
    void client.invalidateQueries({ queryKey: ["coin-shop"] });
    if (status === "paid") for (const key of ["wallet", "cabinet", "shop", "shop-catalog"]) void client.invalidateQueries({ queryKey: [key] });
  }, [client, status]);
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  const order = query.data;
  if (!order) return <Card><Skeleton height={64} /></Card>;
  if (order.status === "paid") return <section className="coins-result coins-result--paid" role="status">
    <span className="coins-result__icon" aria-hidden="true"><CheckIcon size={24} /></span>
    <div><h2>Оплата прошла</h2><p>+{coins(order.coins)} {plural(order.coins, "коин", "коина", "коинов")} уже на балансе. Спасибо за покупку!</p></div>
    <div className="coins-result__actions"><Link hideWhenDenied className="btn btn--primary btn--m" to="/shop">Потратить в магазине</Link><Button onClick={onClose}>Закрыть</Button></div>
  </section>;
  if (order.status === "failed") return <section className="coins-result coins-result--failed" role="alert">
    <span className="coins-result__icon" aria-hidden="true"><AlertIcon size={24} /></span>
    <div><h2>Оплата не прошла</h2><p>{order.failure_reason ?? "Платёж отклонён или отменён."} Деньги не списаны — выберите пакет и попробуйте снова.</p></div>
    <div className="coins-result__actions"><Button onClick={onClose}>Понятно</Button></div>
  </section>;
  const waiting = Date.now() - since < WATCH_MS;
  return <section className="coins-result" role="status">
    <span className="coins-result__icon" aria-hidden="true"><ClockIcon size={24} /></span>
    <div><h2>{waiting ? "Проверяем оплату…" : "Оплата ещё не подтверждена"}</h2><p>{waiting ? "Обычно это занимает несколько секунд. Страницу можно закрыть — коины придут сами." : "Если вы заплатили, коины придут, как только платёжная система подтвердит платёж."}</p></div>
    <div className="coins-result__actions">{order.redirect_url && <a className="btn btn--secondary btn--m" href={order.redirect_url}>Вернуться к оплате</a>}{!waiting && <Button onClick={() => query.refetch()}>Проверить ещё раз</Button>}</div>
  </section>;
}

function Orders({ orders }: { orders: CoinOrder[] }) {
  return <Card title="Мои покупки" subtitle="Последние 10 заказов" padded={false}>
    <ul className="coins-orders">{orders.map((order) => <li key={order.public_id}>
      <span className="coins-orders__what"><strong>{coins(order.coins)} {plural(order.coins, "коин", "коина", "коинов")}</strong><span>{dateTime(order.created_at)}{order.testing ? " · без оплаты (демо или тест)" : ""}</span></span>
      <span className="coins-orders__sum">{tenge(order.amount_tenge)}</span>
      <Badge tone={ORDER_STATUS[order.status].tone}>{ORDER_STATUS[order.status].label}</Badge>
      {order.status === "pending" && order.redirect_url && <a className="coins-orders__resume" href={order.redirect_url}>Продолжить оплату</a>}
    </li>)}</ul>
  </Card>;
}
