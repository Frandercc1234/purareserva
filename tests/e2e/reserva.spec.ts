import { expect, test } from '@playwright/test';
import {
  DIA_MS,
  crearReserva,
  crearSalida,
  db,
  estadoDeReserva,
  irA,
  limpiar,
  simularPagoCompletado,
  stripe,
  unico,
} from './helpers';

const URL_TOUR = '/es/aventuras-rincon/canopy-rincon';

/** Abre el tour con la salida en la URL (como al compartir el enlace) y comprueba que quedó elegida. */
async function elegirSalida(
  page: import('@playwright/test').Page,
  salidaId: string,
) {
  await irA(page, `${URL_TOUR}?salida=${salidaId}`);
  await expect(page.locator(`input[value="${salidaId}"]`)).toBeChecked();
}

async function reservarHastaStripe(
  page: import('@playwright/test').Page,
  salidaId: string,
  email: string,
) {
  await elegirSalida(page, salidaId);
  await page.getByLabel('Nombre completo').fill('Ana Mora');
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Teléfono (con código de país)').fill('+506 8888 7777');
  await page.getByLabel('Personas').fill('2');
  await page
    .getByRole('button', { name: /Pagar depósito/ })
    .or(page.getByRole('button', { name: 'Reservar', exact: true }))
    .click();
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 45_000 });
}

test('el turista reserva, llega a Stripe Checkout y el pago confirma la reserva', async ({
  page,
}) => {
  const salidaId = await crearSalida({ enMs: 3 * DIA_MS, cupo: 5 });
  const email = `${unico('turista')}@example.com`;
  let reservaId: string | undefined;
  let sesionId: string | null = null;

  try {
    await reservarHastaStripe(page, salidaId, email);

    // La reserva quedó pendiente, con el depósito calculado en la base: 65.00 x 2 x 30 %.
    const { data: reserva } = await db
      .from('reservas')
      .select('id, estado, deposito_cents, total_cents, stripe_session_id')
      .eq('email', email)
      .single();
    expect(reserva).toMatchObject({
      estado: 'pendiente_pago',
      total_cents: 13000,
      deposito_cents: 3900,
    });
    reservaId = reserva!.id;
    sesionId = reserva!.stripe_session_id;
    expect(sesionId).toMatch(/^cs_test_/);

    // La sesión de Stripe cobra exactamente el depósito.
    const sesion = await stripe.checkout.sessions.retrieve(sesionId!);
    expect(sesion.amount_total).toBe(3900);
    expect(sesion.currency).toBe('usd');

    // El pago se completa: se simula el aviso firmado de Stripe (en local y en CI).
    await simularPagoCompletado({
      sesionId: sesionId!,
      reservaId: reservaId!,
      successUrl: sesion.success_url!,
    });
    expect((await estadoDeReserva(reservaId!))?.estado).toBe('confirmada');

    // La página de gracias lo muestra confirmado.
    await irA(
      page,
      new URL(sesion.success_url!).pathname +
        new URL(sesion.success_url!).search,
    );
    await expect(page.getByText('¡Tu reserva está confirmada!')).toBeVisible();
    await page.getByRole('link', { name: 'Ver mi reserva' }).click();
    await expect(page.getByText('Confirmada', { exact: true })).toBeVisible();
  } finally {
    if (sesionId)
      await stripe.checkout.sessions.expire(sesionId).catch(() => {});
    await limpiar({
      reservaIds: reservaId ? [reservaId] : [],
      salidaIds: [salidaId],
    });
  }
});

test('pedir más personas que cupos se frena en el formulario y el servidor rechaza si otro toma el último cupo', async ({
  page,
}) => {
  const salidaId = await crearSalida({ enMs: 4 * DIA_MS, cupo: 1 });
  const email = `${unico('sincupo')}@example.com`;
  const reservar = page
    .getByRole('button', { name: /Pagar depósito/ })
    .or(page.getByRole('button', { name: 'Reservar', exact: true }));
  let competidora: string | undefined;
  try {
    await elegirSalida(page, salidaId);
    await page.getByLabel('Nombre completo').fill('Sin Cupo');
    await page.getByLabel('Correo electrónico').fill(email);
    await page
      .getByLabel('Teléfono (con código de país)')
      .fill('+506 8888 7777');

    // Más personas que cupos libres: el formulario lo frena y no llega al servidor.
    await page.getByLabel('Personas').fill('3');
    await reservar.click();
    await expect(page.getByLabel('Personas')).toBeFocused();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Revisá: personas' }),
    ).toBeVisible();

    // Otro turista toma el último cupo mientras este completa el formulario.
    competidora = (
      await crearReserva({ salidaId, personas: 1, estado: 'pendiente_pago' })
    ).id;
    await page.getByLabel('Personas').fill('1');
    await reservar.click();
    await expect(
      page.getByText('Ya no quedan suficientes cupos en esta salida'),
    ).toBeVisible();
    const { count } = await db
      .from('reservas')
      .select('*', { count: 'exact', head: true })
      .eq('email', email);
    expect(count).toBe(0);
  } finally {
    await limpiar({
      reservaIds: competidora ? [competidora] : [],
      salidaIds: [salidaId],
    });
  }
});

test('el enlace con ?salida y ?personas llena el formulario y respeta los cupos', async ({
  page,
}) => {
  const salidaId = await crearSalida({ enMs: 5 * DIA_MS, cupo: 5 });
  try {
    await irA(page, `${URL_TOUR}?salida=${salidaId}&personas=3`);
    await expect(page.locator(`input[value="${salidaId}"]`)).toBeChecked();
    await expect(page.getByLabel('Personas')).toHaveValue('3');

    // Más personas que cupos libres: se ajusta al máximo de la salida.
    await irA(page, `${URL_TOUR}?salida=${salidaId}&personas=9`);
    await expect(page.getByLabel('Personas')).toHaveValue('5');

    // Valores inválidos: queda en 1.
    await irA(page, `${URL_TOUR}?salida=${salidaId}&personas=abc`);
    await expect(page.getByLabel('Personas')).toHaveValue('1');
  } finally {
    await limpiar({ salidaIds: [salidaId] });
  }
});

test('enviar el formulario vacío lleva el foco al selector de salida y lista los errores', async ({
  page,
}, info) => {
  // En móvil la barra de pago no existe hasta elegir una salida: no hay nada que enviar vacío.
  test.skip(info.project.name === 'mobile');
  await irA(page, URL_TOUR);
  await page
    .getByRole('button', { name: /Pagar depósito/ })
    .or(page.getByRole('button', { name: 'Reservar', exact: true }))
    .click();

  // Sin salida elegida, el foco va al día activo del selector.
  await expect(page.locator('#selector-salida [data-foco]')).toBeFocused();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Revisá: salida, nombre' }),
  ).toBeVisible();
  await expect(page.getByText('Elegí tu salida').first()).toBeVisible();

  // Los campos declaran autocompletado para que el navegador los llene.
  await expect(page.getByLabel('Nombre completo')).toHaveAttribute(
    'autocomplete',
    'name',
  );
  await expect(page.getByLabel('Correo electrónico')).toHaveAttribute(
    'autocomplete',
    'email',
  );
  await expect(
    page.getByLabel('Teléfono (con código de país)'),
  ).toHaveAttribute('autocomplete', 'tel');
});

/**
 * Paga en el Checkout de Stripe (versión de diciembre de 2026): la tarjeta va dentro del
 * iframe del formulario y la moneda en otro iframe. Si aparece el selector de moneda se
 * elige USD; eso recarga los métodos de pago, así que después se vuelve a elegir
 * "Tarjeta". El código postal solo se llena si Stripe lo pide.
 */
async function pagarConTarjeta4242(page: import('@playwright/test').Page) {
  const formulario = page.frameLocator(
    'iframe[title="Marco de formulario integrado seguro"]',
  );
  const monedas = page.frameLocator(
    'iframe[title="Selector seguro de divisas"]',
  );
  const numero = formulario.locator('#payment-numberInput');
  // Los radios de Stripe quedan ocultos bajo su propio diseño: se hace clic en el texto.
  const tarjeta = formulario.getByText('Tarjeta', { exact: true });

  // El formulario carga primero; el selector de moneda puede tardar unos segundos más.
  await expect(numero.or(tarjeta).first()).toBeVisible({ timeout: 30_000 });
  const hayMoneda = await monedas
    .locator('#currency-usd')
    .waitFor({ state: 'attached', timeout: 8_000 })
    .then(() => true, () => false);
  if (hayMoneda) {
    // El input del radio está oculto (u-visually-hidden). Se elige la opción como una
    // persona: clic en la opción "US$" y, si no cambió (pasa en móvil), con el teclado.
    const usd = monedas.locator('#currency-usd');
    await expect(async () => {
      await monedas.getByText(/US\$/).click();
      if (!(await usd.isChecked())) {
        await monedas.locator('#currency-crc').focus();
        await page.keyboard.press('ArrowRight');
      }
      await expect(usd).toBeChecked({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });
    // Cambiar de moneda recarga los métodos de pago: se vuelve a elegir "Tarjeta". En
    // escritorio es una opción de una lista; en móvil, un acordeón que puede venir abierto
    // (si se toca abierto, se cierra).
    const acordeonTarjeta = formulario.getByRole('button', {
      name: 'Tarjeta',
      exact: true,
    });
    await expect(tarjeta.or(acordeonTarjeta).first()).toBeVisible({
      timeout: 30_000,
    });
    if (await acordeonTarjeta.isVisible()) {
      if ((await acordeonTarjeta.getAttribute('aria-expanded')) !== 'true') {
        await acordeonTarjeta.click();
      }
    } else {
      await tarjeta.click();
    }
    await expect(numero).toBeVisible({ timeout: 30_000 });
  }

  // Stripe puede volver a montar el formulario después de cambiar la moneda y borrar lo
  // escrito. Se llena, se comprueba, se paga y se espera la página de gracias; si algo se
  // perdió, Checkout no cobra (marca los campos vacíos) y se vuelve a intentar.
  const caducidad = formulario.locator('#payment-expiryInput');
  const cvc = formulario.locator('#payment-cvcInput');
  const titular = formulario.locator('#payment-nameInput');
  const postal = formulario.locator('#payment-postalCodeInput');
  await expect(async () => {
    await numero.fill('4242 4242 4242 4242');
    await caducidad.fill('12 / 34');
    await cvc.fill('123');
    await titular.fill('Ana Mora');
    if (await postal.isVisible()) await postal.fill('10001');
    await expect(numero).toHaveValue(/4242 4242 4242 4242/, { timeout: 2_000 });
    await expect(caducidad).toHaveValue(/12 \/ 34/, { timeout: 2_000 });
    await expect(cvc).toHaveValue('123', { timeout: 2_000 });
    await expect(titular).toHaveValue('Ana Mora', { timeout: 2_000 });
    // Se paga con el teclado: en móvil Playwright no logra desplazar hasta el botón
    // dentro del iframe ("outside of the viewport") y el clic nunca llega.
    await formulario
      .getByTestId('payment-form-submit-button')
      .press('Enter', { timeout: 5_000 });
    await page.waitForURL(/\/es\/reserva\/gracias/, { timeout: 30_000 });
  }).toPass({ timeout: 150_000 });
}

// Pago real con la tarjeta de prueba 4242 en Stripe Checkout. Necesita `stripe listen`
// reenviando a /api/stripe/webhook y se activa con E2E_STRIPE_REAL=1. Los selectores de
// la página de Stripe pueden cambiar con el tiempo.
test('pago real con la tarjeta de prueba 4242', async ({ page }) => {
  test.skip(
    !process.env.E2E_STRIPE_REAL,
    'Se activa con E2E_STRIPE_REAL=1 y stripe listen corriendo',
  );
  test.setTimeout(240_000);
  const salidaId = await crearSalida({ enMs: 5 * DIA_MS, cupo: 5 });
  const email = `${unico('pago')}@example.com`;
  let reservaId: string | undefined;
  try {
    await reservarHastaStripe(page, salidaId, email);
    await pagarConTarjeta4242(page);
    await page.waitForURL(/\/es\/reserva\/gracias/, { timeout: 90_000 });
    await expect(page.getByText('¡Tu reserva está confirmada!')).toBeVisible({
      timeout: 45_000,
    });
    const { data } = await db
      .from('reservas')
      .select('id, estado')
      .eq('email', email)
      .single();
    reservaId = data!.id;
    expect(data!.estado).toBe('confirmada');
  } finally {
    await limpiar({
      reservaIds: reservaId ? [reservaId] : [],
      salidaIds: [salidaId],
    });
  }
});
