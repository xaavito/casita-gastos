// Writes the skill's interaction model, the same for every Spanish locale. Usage: node alexa/build-model.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const LOCALES = ['es-US', 'es-MX', 'es-ES'];
/* With and without the accent: Alexa may transcribe the voseo either way */
const both = (...xs) => xs.flatMap(x => [x, x.normalize('NFD').replace(/\p{M}/gu, '')]).filter((x, i, a) => a.indexOf(x) === i);
const anotar = both('anotá', 'agregá', 'sumá', 'poné', 'anota', 'agrega', 'añade', 'apunta', 'apuntá');

const CATEGORIES = [
  ['Súper', ['super', 'supermercado', 'el súper', 'el super', 'almacén', 'chino']],
  ['Comida afuera', ['delivery', 'comida', 'pedido', 'restaurante', 'comida afuera']],
  ['Chicos', ['los chicos', 'nene', 'nena', 'colegio']],
  ['Casa', ['la casa', 'hogar']],
  ['Transporte', ['colectivo', 'tren', 'uber', 'taxi']],
  ['Salud', ['farmacia', 'médico', 'remedios']],
  ['Salidas', ['salida', 'cine', 'paseo']],
  ['Misc', ['varios', 'otros', 'otro', 'miscelánea']],
  ['Impuestos', ['impuesto']],
  ['Servicios', ['internet', 'celular', 'teléfono', 'streaming']],
  ['Auto', ['el auto', 'coche', 'mecánico', 'estacionamiento', 'nafta', 'combustible']],
  ['Limpieza', ['artículos de limpieza']],
  ['Verdulería', ['verdura', 'verduras', 'fruta', 'frutas', 'la verdulería']],
  ['Carnicería', ['carne', 'la carnicería']],
  ['Panadería', ['pan', 'facturas', 'la panadería']],
  ['Dietética', ['la dietética']],
  ['Jardín', ['el jardín', 'plantas', 'vivero']],
  ['Luz', []], ['Gas', []], ['Agua', []],
];

/* A household's own categories (gitignored): {"remove": ["Chicos"], "add": [["Name", ["synonym"]]]} */
const LOCAL = new URL('categories.local.json', import.meta.url);
const local = existsSync(LOCAL) ? JSON.parse(readFileSync(LOCAL, 'utf8')) : null;
if (local) CATEGORIES.splice(0, CATEGORIES.length, ...CATEGORIES.filter(([name]) => !local.remove?.includes(name)), ...(local.add ?? []));

const model = {
  interactionModel: {
    languageModel: {
      invocationName: 'la casita',
      intents: [
        { name: 'AddShoppingIntent', slots: [{ name: 'item', type: 'AMAZON.SearchQuery' }],
          samples: [...anotar.map(v => `${v} {item}`), ...anotar.map(v => `${v} {item} a la lista`), ...anotar.map(v => `${v} {item} en compras`),
            ...both('que anote {item}', 'que agregue {item}', 'hay que comprar {item}', 'falta {item}', 'se acabó {item}', 'nos quedamos sin {item}')] },
        { name: 'AddTaskIntent', slots: [{ name: 'task', type: 'AMAZON.SearchQuery' }],
          samples: [...anotar.map(v => `${v} la tarea {task}`), ...both('que anote la tarea {task}', 'que agregue la tarea {task}', 'nueva tarea {task}',
            'tarea {task}', 'hay que hacer {task}', 'recordame {task}')] },
        { name: 'ReadListIntent', slots: [{ name: 'list', type: 'LIST_NAME' }],
          samples: both('qué falta comprar', 'qué hay que comprar', 'qué hay en la lista', 'qué hay en {list}', 'qué hay en la lista de {list}',
            'leé la lista de {list}', 'leeme la lista de {list}', 'decime la lista de {list}', 'qué tareas hay', 'qué hay que hacer',
            'qué hay pendiente', 'qué falta', 'la lista de {list}') },
        { name: 'AddExpenseIntent', slots: [{ name: 'amount', type: 'AMAZON.NUMBER' }, { name: 'category', type: 'CATEGORY' }],
          samples: both('cargá {amount} de {category}', 'cargá {amount} pesos de {category}', 'cargá {amount} en {category}',
            'cargá un gasto de {amount} en {category}', 'cargá un gasto de {amount} pesos en {category}', 'gasté {amount} en {category}',
            'gasté {amount} pesos en {category}', 'gastamos {amount} en {category}', 'pagué {amount} de {category}', 'un gasto de {amount} en {category}',
            'que cargue {amount} de {category}', 'que cargue {amount} pesos en {category}', 'cargá un gasto') },
        { name: 'AMAZON.HelpIntent', samples: [] }, { name: 'AMAZON.StopIntent', samples: [] }, { name: 'AMAZON.CancelIntent', samples: [] },
        { name: 'AMAZON.NoIntent', samples: [] }, { name: 'AMAZON.YesIntent', samples: [] }, { name: 'AMAZON.FallbackIntent', samples: [] },
        { name: 'AMAZON.NavigateHomeIntent', samples: [] },
      ],
      types: [
        { name: 'LIST_NAME', values: [{ name: { value: 'compras', synonyms: ['las compras', 'súper', 'supermercado', 'mandados'] } },
          { name: { value: 'tareas', synonyms: ['las tareas', 'pendientes', 'cosas para hacer'] } }] },
        { name: 'CATEGORY', values: CATEGORIES.map(([value, synonyms]) => ({ name: { value, synonyms } })) },
      ],
    },
    dialog: {
      delegationStrategy: 'ALWAYS',
      intents: [{
        name: 'AddExpenseIntent', confirmationRequired: true, prompts: { confirmation: 'Confirm.Intent.Expense' },
        slots: [
          { name: 'amount', type: 'AMAZON.NUMBER', elicitationRequired: true, confirmationRequired: false, prompts: { elicitation: 'Elicit.Slot.Amount' } },
          { name: 'category', type: 'CATEGORY', elicitationRequired: true, confirmationRequired: false, prompts: { elicitation: 'Elicit.Slot.Category' } },
        ],
      }],
    },
    prompts: [
      { id: 'Confirm.Intent.Expense', variations: [{ type: 'PlainText', value: '¿Cargo {amount} pesos en {category}?' }] },
      { id: 'Elicit.Slot.Amount', variations: [{ type: 'PlainText', value: '¿Cuánto fue?' }] },
      { id: 'Elicit.Slot.Category', variations: [{ type: 'PlainText', value: '¿En qué categoría? Por ejemplo súper, verdulería o transporte.' }] },
    ],
  },
};

for (const locale of LOCALES) writeFileSync(new URL(`interactionModels/${locale}${local ? '.local' : ''}.json`, import.meta.url), JSON.stringify(model, null, 2) + '\n');
console.log(`wrote ${LOCALES.join(', ')}`);
