import { describe, expect, it } from 'vitest';
import {
  commodityGroupOf,
  comparableTypeName,
  decideRegion,
  matchRegion,
  normalizePlace,
} from '../src/modules/initial-import/region-match.js';

// MIG-09/10, MAN-11: region of an imported company from the analyst's Region column or the Adata legal address.
// Addresses below are invented: street names, houses and postcodes are fictional.
const code = (text: string | null) => {
  const m = matchRegion(text);
  return m.state === 'matched' ? m.code : m.state;
};

describe('matchRegion: столбец Region книги аналитика', () => {
  it.each([
    ['Almaty', 'KZ-ALA'],
    ['Almaty region', 'KZ-ALM'],
    ['Almaty Region', 'KZ-ALM'],
    ['Astana', 'KZ-AST'],
    ['Shymkent', 'KZ-SHY'],
    ['Atyrau region', 'KZ-ATY'],
    ['Mangystau region', 'KZ-MAN'],
    ['Karagandy region', 'KZ-KAR'],
    ['Pavlodar region', 'KZ-PAV'],
    ['Aktobe region', 'KZ-AKT'],
    ['Akmola region', 'KZ-AKM'],
    ['Zhambyl region', 'KZ-ZHA'],
    ['Kostanay region', 'KZ-KUS'],
    ['Turkestan region', 'KZ-YUZ'],
    ['Kyzylorda region', 'KZ-KZY'],
    ['WKO', 'KZ-ZAP'],
    ['EKO', 'KZ-VOS'],
    ['NKO', 'KZ-SEV'],
    ['Abay region', 'KZ-ABA'],
    ['Zhetysu region', 'KZ-ZHT'],
    ['Ulytau region', 'KZ-ULY'],
    ['Temirtau', 'KZ-KAR'],
    ['  almaty  ', 'KZ-ALA'],
  ])('%s → %s', (text, expected) => expect(code(text)).toBe(expected));

  it('пусто и незнакомое — неизвестно, не угадывается', () => {
    expect(code(null)).toBe('unknown');
    expect(code('')).toBe('unknown');
    expect(code('   ')).toBe('unknown');
    expect(code('N/A')).toBe('unknown');
    expect(code('Kazakhstan')).toBe('unknown');
    expect(code('Moscow')).toBe('unknown');
  });
});

describe('matchRegion: юридический адрес (русский, казахский, латиница)', () => {
  it.each([
    ['Казахстан, Атырауская обл., г. Атырау, ул. Вымышленная, д. 1', 'KZ-ATY'],
    ['050000, Республика Казахстан, г.Алматы, Бостандыкский район, ул. Придуманная, 10', 'KZ-ALA'],
    ['Казахстан, Алматинская область, Карасайский район, с. Тестовое, ул. Новая 5', 'KZ-ALM'],
    ['Қазақстан, Алматы облысы, Талғар ауданы, Тест ауылы', 'KZ-ALM'],
    ['Қазақстан, Алматы қаласы, Медеу ауданы, Ойдан шығарылған көшесі, 7', 'KZ-ALA'],
    ['Казахстан, г. Нур-Султан, район Есиль, проспект Выдуманный, 3', 'KZ-AST'],
    ['Kazakhstan, Nur-Sultan city, Esil district, Fictional street 4', 'KZ-AST'],
    ['г. Астана, район Алматы, ул. Условная, 2', 'KZ-AST'],
    ['Мангистауская обл., г. Актау, мкр. 99, зд. 1', 'KZ-MAN'],
    ['Западно-Казахстанская область, г. Уральск, ул. Тестовая 1', 'KZ-ZAP'],
    ['ЗКО, Бурлинский р-н, г. Аксай, промзона', 'KZ-ZAP'],
    ['Батыс Қазақстан облысы, Орал қ., Сынақ көшесі 2', 'KZ-ZAP'],
    ['Восточно-Казахстанская обл., г. Усть-Каменогорск, ул. Пример 3', 'KZ-VOS'],
    ['Северо-Казахстанская область, г. Петропавловск, ул. Образец 8', 'KZ-SEV'],
    ['Карагандинская обл., г. Темиртау, ул. Макет, 1', 'KZ-KAR'],
    ['Павлодарская обл., г. Экибастуз, ул. Схема 6', 'KZ-PAV'],
    ['Актюбинская обл., г. Актобе, пр. Набросок 12', 'KZ-AKT'],
    ['Акмолинская обл., г. Кокшетау, ул. Эскиз 4', 'KZ-AKM'],
    ['Жамбылская обл., г. Тараз, ул. Черновик 9', 'KZ-ZHA'],
    ['Кызылординская обл., г. Кызылорда, ул. Пробная 2', 'KZ-KZY'],
    ['Костанайская обл., г. Рудный, ул. Опытная 3', 'KZ-KUS'],
    ['Туркестанская обл., г. Кентау, ул. Тест 1', 'KZ-YUZ'],
    ['Южно-Казахстанская обл., Сайрамский р-н, с. Пример', 'KZ-YUZ'],
    ['г. Шымкент, Абайский р-н, ул. Тестовая 5', 'KZ-SHY'],
    ['Pavlodar region, Pavlodar, Fictional street 1', 'KZ-PAV'],
  ])('%s → %s', (text, expected) => expect(code(text)).toBe(expected));

  it('Нур-Султан — это Астана во всех написаниях', () => {
    for (const text of ['г. Нур-Султан', 'г.Нур-Султан', 'Нұр-Сұлтан қаласы', 'Nur-Sultan', 'г. Астана'])
      expect(code(text)).toBe('KZ-AST');
  });

  it('новые области 2022 года: «область Абай», «область Жетісу», «область Ұлытау» и их города', () => {
    expect(code('Казахстан, область Абай, г. Семей, ул. Вымышленная 1')).toBe('KZ-ABA');
    expect(code('Абай облысы, Семей қаласы, Сынақ көшесі 3')).toBe('KZ-ABA');
    expect(code('Абайская область, г. Курчатов')).toBe('KZ-ABA');
    expect(code('область Жетісу, г. Талдыкорган, ул. Тест 2')).toBe('KZ-ZHT');
    expect(code('Жетысуская область, г. Текели')).toBe('KZ-ZHT');
    expect(code('область Ұлытау, г. Жезказган, ул. Пример 4')).toBe('KZ-ULY');
    expect(code('Улытауская обл., г. Сатпаев')).toBe('KZ-ULY');
  });

  it('прежняя область в адресе и город новой области — новая область (2018, 2022)', () => {
    expect(code('Восточно-Казахстанская обл., г. Семей, ул. Старая 1')).toBe('KZ-ABA');
    expect(code('Алматинская обл., г. Талдыкорган, ул. Старая 2')).toBe('KZ-ZHT');
    expect(code('Карагандинская обл., г. Жезказган, ул. Старая 3')).toBe('KZ-ULY');
    expect(code('ЮКО, г. Шымкент, ул. Старая 4')).toBe('KZ-SHY');
  });

  it('улица, проспект, район или микрорайон с названием города — не город', () => {
    expect(code('ул. Атырау, 5')).toBe('unknown');
    expect(code('пр. Абая, 10')).toBe('unknown');
    expect(code('мкр. Аксай-4, д. 12')).toBe('unknown');
    expect(code('Тараз көшесі, 3')).toBe('unknown');
    // «Абайский р-н» после области — район, а не область Абай.
    expect(code('Карагандинская обл., Абайский р-н, ул. Пример 1')).toBe('KZ-KAR');
    // Город с признаком важнее голого названия в названии микрорайона.
    expect(code('г. Алматы, Ауэзовский р-н, Аксай 3а, д. 1')).toBe('KZ-ALA');
    // Улица, названная по другому городу, в адресе с городом.
    expect(code('г. Актобе, ул. Павлодарская, 4')).toBe('KZ-AKT');
  });

  it('разные регионы без правила преемства — неоднозначно, не угадывается', () => {
    expect(matchRegion('Атырауская обл., г. Петропавловск')).toEqual({
      state: 'ambiguous',
      codes: ['KZ-ATY', 'KZ-SEV'],
    });
    expect(matchRegion('Павлодарская обл., Карагандинская обл.')).toMatchObject({ state: 'ambiguous' });
    expect(matchRegion('г. Алматы, г. Астана')).toMatchObject({ state: 'ambiguous' });
  });
});

describe('decideRegion: книга аналитика, затем адрес Adata', () => {
  it('книга побеждает адрес Adata', () => {
    expect(decideRegion(['Atyrau region'], 'г. Алматы, ул. Офисная 1')).toEqual({
      state: 'matched',
      code: 'KZ-ATY',
      source: 'workbook',
    });
    expect(decideRegion(['Astana', 'Astana', null], null)).toMatchObject({ code: 'KZ-AST', source: 'workbook' });
  });
  it('пустой столбец во всех строках — адрес Adata', () => {
    expect(decideRegion([null, '  '], 'Мангистауская обл., г. Актау')).toEqual({
      state: 'matched',
      code: 'KZ-MAN',
      source: 'adata',
    });
    expect(decideRegion([], 'Казахстан')).toEqual({ state: 'unknown' });
    expect(decideRegion([], null)).toEqual({ state: 'unknown' });
    expect(decideRegion([], 'Атырауская обл., г. Петропавловск')).toEqual({ state: 'ambiguous' });
  });
  it('строки книги с разными регионами: адрес Adata решает, только если называет один из них', () => {
    expect(decideRegion(['Almaty', 'Atyrau region'], 'Атырауская обл., г. Атырау')).toMatchObject({
      code: 'KZ-ATY',
      source: 'adata',
    });
    expect(decideRegion(['Almaty', 'Atyrau region'], 'г. Астана')).toEqual({ state: 'ambiguous' });
    expect(decideRegion(['Almaty', 'Atyrau region'], null)).toEqual({ state: 'ambiguous' });
  });
  it('незнакомое значение книги рядом со знакомым не мешает и не заменяет адрес', () => {
    expect(decideRegion(['Somewhere', 'Pavlodar region'], null)).toMatchObject({ code: 'KZ-PAV', source: 'workbook' });
    expect(decideRegion(['Somewhere'], 'г. Шымкент')).toMatchObject({ code: 'KZ-SHY', source: 'adata' });
  });
});

describe('товарная группа и тип из книги аналитика (MAN-23)', () => {
  it('группа — только буква A–E; OUT OF, N/A и пусто — без группы', () => {
    expect(['A', 'b', ' C ', 'D', 'E'].map(commodityGroupOf)).toEqual(['A', 'B', 'C', 'D', 'E']);
    for (const v of ['OUT OF', 'N/A', '', null, undefined, 'F', 'AB']) expect(commodityGroupOf(v)).toBeNull();
  });
  it('название типа сравнивается без регистра, пробелов и знаков', () => {
    expect(comparableTypeName('Steel/ Metal Materials')).toBe(comparableTypeName('steel / metal materials'));
    expect(comparableTypeName(' Valves ')).toBe(comparableTypeName('VALVES'));
    expect(comparableTypeName('Pumps & Seals')).not.toBe(comparableTypeName('Pumps'));
  });
  it('нормализация сохраняет казахские буквы и заменяет ё', () => {
    expect(normalizePlace('Қарағанды  облысы, Ёлка')).toBe('қарағанды облысы елка');
  });
});
