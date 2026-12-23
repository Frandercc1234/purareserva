// Datos de la demo que restaura /api/demo/restaurar: los mismos valores de
// supabase/seed.sql (que no pone portada). tests/unit/demo-datos.test.ts falla si se separan.

export const NEGOCIOS_DEMO = [
  {
    id: 'aaaaaaaa-0000-0000-0000-000000000001',
    owner_id: '11111111-1111-1111-1111-111111111111',
    slug: 'aventuras-rincon',
    nombre: 'Aventuras Rincón',
    descripcion_es: 'Tours de aventura en el Rincón de la Vieja.',
    descripcion_en: 'Adventure tours at Rincón de la Vieja.',
    email_contacto: 'dueno1@test.com',
    whatsapp: '+50688887777',
    deposito_pct: 30,
    horas_cancelacion: 24,
    activo: true,
    portada_url: null,
  },
  {
    id: 'aaaaaaaa-0000-0000-0000-000000000002',
    owner_id: '22222222-2222-2222-2222-222222222222',
    slug: 'mar-y-sol-tamarindo',
    nombre: 'Mar y Sol Tamarindo',
    descripcion_es: 'Experiencias en el mar frente a Tamarindo.',
    descripcion_en: 'Ocean experiences off Tamarindo.',
    email_contacto: 'dueno2@test.com',
    whatsapp: '+50687776666',
    deposito_pct: 25,
    horas_cancelacion: 48,
    activo: true,
    portada_url: null,
  },
];

export const TOURS_DEMO = [
  {
    id: 'bbbbbbbb-0000-0000-0000-000000000001',
    negocio_id: 'aaaaaaaa-0000-0000-0000-000000000001',
    slug: 'canopy-rincon',
    nombre_es: 'Canopy en el Rincón',
    nombre_en: 'Rincón Canopy',
    descripcion_es: 'Tirolesa entre el bosque tropical.',
    descripcion_en: 'Zip line through the tropical forest.',
    precio_cents: 6500,
    duracion_min: 150,
    cupo_default: 12,
    punto_encuentro: 'Entrada principal del parque',
    punto_encuentro_en: 'Park main entrance',
    imagen_url: '/tours/canopy.jpg',
    activo: true,
  },
  {
    id: 'bbbbbbbb-0000-0000-0000-000000000002',
    negocio_id: 'aaaaaaaa-0000-0000-0000-000000000001',
    slug: 'aguas-termales',
    nombre_es: 'Aguas termales y barro',
    nombre_en: 'Hot springs and mud',
    descripcion_es: 'Relax en aguas termales volcánicas.',
    descripcion_en: 'Relax in volcanic hot springs.',
    precio_cents: 4500,
    duracion_min: 180,
    cupo_default: 20,
    punto_encuentro: 'Recepción de las termales',
    punto_encuentro_en: 'Hot springs reception',
    imagen_url: '/tours/termales.jpg',
    activo: true,
  },
  {
    id: 'bbbbbbbb-0000-0000-0000-000000000003',
    negocio_id: 'aaaaaaaa-0000-0000-0000-000000000002',
    slug: 'catamaran-atardecer',
    nombre_es: 'Catamarán al atardecer',
    nombre_en: 'Sunset catamaran',
    descripcion_es: 'Navegá la costa con bebidas incluidas.',
    descripcion_en: 'Sail the coast, drinks included.',
    precio_cents: 8500,
    duracion_min: 180,
    cupo_default: 25,
    punto_encuentro: 'Muelle de Tamarindo',
    punto_encuentro_en: 'Tamarindo pier',
    imagen_url: '/tours/catamaran.jpg',
    activo: true,
  },
  {
    id: 'bbbbbbbb-0000-0000-0000-000000000004',
    negocio_id: 'aaaaaaaa-0000-0000-0000-000000000002',
    slug: 'snorkel-bahia',
    nombre_es: 'Snorkel en la bahía',
    nombre_en: 'Bay snorkeling',
    descripcion_es: 'Snorkel con guía y equipo incluido.',
    descripcion_en: 'Guided snorkeling, gear included.',
    precio_cents: 5500,
    duracion_min: 120,
    cupo_default: 10,
    punto_encuentro: 'Playa Tamarindo, torre de salvavidas',
    punto_encuentro_en: 'Tamarindo Beach, lifeguard tower',
    imagen_url: '/tours/snorkel.jpg',
    activo: true,
  },
];

/** Horarios de salida por tour, en hora de Costa Rica. */
export const HORARIOS_DEMO: Record<string, string[]> = {
  'canopy-rincon': ['08:00', '10:30', '13:00'],
  'aguas-termales': ['09:00', '14:00'],
  'catamaran-atardecer': ['16:30'],
  'snorkel-bahia': ['08:00', '10:30'],
};

/** Datos con los que se reemplazan los personales. Cumplen los checks de `reservas`. */
export const ANONIMO = {
  nombre: 'Anonimizado',
  email: 'anonimo@example.invalid',
  telefono: '00000000',
};

/** Salidas desde mañana hasta dentro de 14 días, como el seed. */
export const DIAS_DEMO = 14;
