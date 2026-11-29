CREATE TABLE "help_article_roles" (
	"article_id" uuid NOT NULL,
	"role" "role" NOT NULL,
	CONSTRAINT "help_article_roles_article_id_role_pk" PRIMARY KEY("article_id","role")
);
--> statement-breakpoint
CREATE TABLE "help_articles" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"category" text NOT NULL,
	"title_i18n" jsonb NOT NULL,
	"content_i18n" jsonb NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by_user_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"source" text DEFAULT 'editorial' NOT NULL,
	"sort_order" integer DEFAULT 10000 NOT NULL,
	CONSTRAINT "help_article_shape" CHECK (version>0 and category in ('catalogue','profile','analytics','inquiries','access','tasks','development','documents') and state in ('draft','published','hidden') and source in ('reference','editorial') and (source='reference' or updated_by_user_id is not null) and jsonb_typeof(title_i18n)='object' and jsonb_typeof(content_i18n)='object' and (state<>'published' or (portal_news_valid_copy(title_i18n,240) and portal_news_valid_copy(content_i18n,12000))))
);
--> statement-breakpoint
CREATE TABLE "portal_help_contact" (
	"id" integer PRIMARY KEY NOT NULL,
	"support_email" text,
	"version" integer NOT NULL,
	"updated_by_user_id" uuid NOT NULL,
	CONSTRAINT "help_contact_singleton" CHECK (id=1 and version>0)
);
--> statement-breakpoint
ALTER TABLE "help_article_roles" ADD CONSTRAINT "help_article_roles_article_id_help_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."help_articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "help_articles" ADD CONSTRAINT "help_articles_updated_by_user_id_user_accounts_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_help_contact" ADD CONSTRAINT "portal_help_contact_updated_by_user_id_user_accounts_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "help_roles_reader" ON "help_article_roles" USING btree ("role","article_id");--> statement-breakpoint
CREATE INDEX "help_visible_order" ON "help_articles" USING btree ("sort_order","id") WHERE state='published' and deleted_at is null;
--> statement-breakpoint
CREATE FUNCTION public.help_assert_audience(a uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.help_articles WHERE id=a AND state='published' AND deleted_at IS NULL FOR UPDATE;
  IF FOUND AND NOT EXISTS (SELECT FROM public.help_article_roles WHERE article_id=a) THEN
    RAISE EXCEPTION 'A published help article requires an audience' USING ERRCODE='23514';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.help_check_publication() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME='help_articles' THEN PERFORM public.help_assert_audience(NEW.id);
  ELSE
    IF TG_OP<>'INSERT' THEN PERFORM public.help_assert_audience(OLD.article_id); END IF;
    IF TG_OP<>'DELETE' THEN PERFORM public.help_assert_audience(NEW.article_id); END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER help_publication_audience AFTER INSERT OR UPDATE ON public.help_articles
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.help_check_publication();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER help_publication_roles AFTER INSERT OR DELETE OR UPDATE ON public.help_article_roles
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.help_check_publication();
--> statement-breakpoint
-- Approved trilingual instructional copy, no demo administrators, timestamps or contact addresses.
INSERT INTO public.help_articles(id,category,title_i18n,content_i18n,state,source,sort_order) VALUES
('26691a4e-57b2-5080-93e3-564c594124c9','catalogue','{"ru": "Как найти производителя с проверкой Adata?", "kk": "Adata тексерген өндірушіні қалай табуға болады?", "en": "How do I find manufacturers with an Adata check?"}'::jsonb,'{"ru": "Откройте «Производители» и укажите название или БИН. В дополнительных фильтрах выберите «Проверка Adata», затем добавьте регион и товарный вид. Внутри одного фильтра подойдёт любое выбранное значение, а между фильтрами должны совпасть все условия", "kk": "«Өндірушілер» бөлімінде атауын немесе БСН енгізіңіз. Қосымша сүзгілерден Adata тексеруін таңдап, өңір мен өнім түрін қосыңыз. Бір сүзгідегі мәндердің біреуі сәйкес келсе жеткілікті, ал бөлек сүзгілердің барлық шарты орындалуы керек", "en": "Open Manufacturers and enter a name or business identification number (BIN). In More filters, select the Adata check, then narrow the list by region or product type. Any selected value can match within a filter, while each separate filter must match"}'::jsonb,'published','reference',1),
('f12f3dbe-cc94-53e2-8906-4f3135c85d41','inquiries','{"ru": "Как скрыть свою организацию и подключить IMBC к диалогу?", "kk": "Ұйым атауын қалай жасырып, IMBC-ті диалогқа қосуға болады?", "en": "How do I hide my organization and involve IMBC in a conversation?"}'::jsonb,'{"ru": "В разделе «Запросы» создайте запрос производителю. Перед отправкой выберите скрытие организации, если производитель не должен видеть её название. Специалист IMBC может участвовать в той же переписке. Следите за статусами «Ожидает ответа» и «Получен ответ», а отметку о прочтении меняйте отдельно", "kk": "«Сұраулар» бөлімінде өндірушіге сұрау жасаңыз. Өндіруші ұйым атауын көрмеуі керек болса, жібермес бұрын атауды жасыруды таңдаңыз. IMBC маманы сол диалогқа қатыса алады. «Жауап күтілуде» және «Жауап алынды» мәртебелерін бақылаңыз. Оқылғаны туралы белгіні бөлек өзгерте аласыз", "en": "In Inquiries, create an inquiry for a manufacturer. Choose to hide your organization before sending if its name should remain private. An IMBC specialist can participate in the same conversation. Track Awaiting Reply and Replied, and change the read indicator independently"}'::jsonb,'published','reference',2),
('f9bac389-f489-55b0-978c-b9f5e1efa64f','analytics','{"ru": "Как отобрать производителей на карте Казахстана?", "kk": "Қазақстан картасынан өндірушілерді қалай таңдауға болады?", "en": "How do I select manufacturers on the Kazakhstan map?"}'::jsonb,'{"ru": "В «Обзоре» выберите один или несколько регионов на карте. Проверьте выбор по названиям регионов и сопоставьте численность производителей с товарными группами. Перейдите в каталог, чтобы увидеть компании из выбранной выборки", "kk": "Шолудағы картадан бір немесе бірнеше өңірді таңдаңыз. Өңір атауларын тексеріп, өндірушілер санын тауар топтары бойынша салыстырыңыз. Таңдалған компанияларды көру үшін каталогқа өтіңіз", "en": "Select one or more regions on the Overview map. Check the selected region names and compare manufacturer counts by product group. Open the catalogue to see the companies in that selection"}'::jsonb,'published','reference',3),
('84f43739-51bc-53d1-8e2f-d2b5d7487ae3','catalogue','{"ru": "Как посмотреть профиль проверенной компании?", "kk": "Тексерілген компанияның профилін қалай көруге болады?", "en": "How do I view a verified company?"}'::jsonb,'{"ru": "В разделе «Производители» найдите проверенную компанию по названию или БИН и откройте профиль. Сравните продукцию, сведения об обследовании и доступные документы. При наличии отчёта Due Diligence (Adata) проверьте его дату", "kk": "«Өндірушілер» бөлімінен тексерілген компанияны атауы немесе БСН бойынша тауып, профилін ашыңыз. Өнімдерді, алаңды тексеру деректерін және қолжетімді құжаттарды салыстырыңыз. Due Diligence (Adata) есебі болса, күнін тексеріңіз", "en": "In Manufacturers, find a verified company by name or BIN and open Company Profile. Compare products, Site Inspection information and available documents. If a Due Diligence (Adata) report is present, check its date"}'::jsonb,'published','reference',4),
('3ba29056-b096-53b8-abd6-998042e2d97e','analytics','{"ru": "Как проверить, из каких компаний складывается показатель?", "kk": "Көрсеткішке қандай компаниялар кіретінін қалай тексеруге болады?", "en": "How do I see which companies contribute to a metric?"}'::jsonb,'{"ru": "На «Обзоре» выберите регион, товарную группу или вид продукции. Сопоставьте показатели с распределением на карте и диаграмме, затем откройте выборку производителей. Сбросьте фильтры, чтобы вернуться к показателям всей базы", "kk": "Шолудан өңірді, тауар тобын немесе өнім түрін таңдаңыз. Көрсеткіштерді карта мен диаграммадағы үлестіріммен салыстырып, өндірушілер тізімін ашыңыз. Бүкіл базаға оралу үшін сүзгілерді тазалаңыз", "en": "Choose a region, product group or product type in Overview. Compare the figures with the map and chart, then open the filtered manufacturer list. Clear the filters to return to the figures for the whole database"}'::jsonb,'published','reference',5),
('c756657f-bbd3-5ca3-adb9-635a1867e2ca','profile','{"ru": "Что заполнить в семи разделах профиля?", "kk": "Профильдің жеті бөлімінде нені толтыру қажет?", "en": "What should I complete in the seven profile sections?"}'::jsonb,'{"ru": "Внесите общие сведения, контакты, персонал, сертификаты, документы, продукцию и производственные площадки. Укажите основной контакт для связи, проверьте email и телефон. Перед отправкой просмотрите индикаторы разделов и заполните отмеченные обязательные поля", "kk": "Жалпы мәліметті, контактілерді, персоналды, сертификаттарды, құжаттарды, өнімдер мен өндірістік алаңдарды енгізіңіз. Байланыс үшін негізгі контактіні көрсетіп, электрондық пошта мен телефонды тексеріңіз. Жіберер алдында бөлім көрсеткіштерін қарап, белгіленген міндетті өрістерді толтырыңыз", "en": "Complete general information, contacts, personnel, certificates, documents, products and production sites. Set a Primary Contact and check their email and phone number. Before submitting, review the section indicators and fill in any required fields"}'::jsonb,'published','reference',6),
('1dee8448-5e0b-5f6c-8d6c-9ef141acf248','profile','{"ru": "Как исправить замечания после возврата на доработку?", "kk": "Түзетуге қайтарылған профильдегі ескертуді қалай жоюға болады?", "en": "How do I address reviewer comments?"}'::jsonb,'{"ru": "При статусе «Требует доработки» откройте профиль. Перейдите в отмеченный раздел, прочитайте замечание у поля и исправьте значение или вложение. После устранения замечаний сохраните изменения и снова отправьте профиль на проверку", "kk": "«Түзету қажет» мәртебесінде профильді ашыңыз. Белгіленген бөлімге өтіп, өрістің ескертуін оқыңыз, мәнді не тіркемені түзетіңіз. Барлық ескертуді түзеткен соң өзгерістерді сақтап, профильді қайта тексеруге жіберіңіз", "en": "When the status is Needs Revision, open Company Profile and go to the marked section. Read the comment at the relevant field and update the value or attachment. After addressing the comments, save your changes and resubmit for review"}'::jsonb,'published','reference',7),
('52218887-3cc7-5b9c-9ff9-f25073f6b421','inquiries','{"ru": "Как ответить Оператору или написать в IMBC?", "kk": "Операторға қалай жауап беруге немесе IMBC-ге жазуға болады?", "en": "How do I reply to an Operator or contact IMBC?"}'::jsonb,'{"ru": "Откройте «Запросы» и выберите цепочку. Если отправитель скрыл организацию, в переписке отображается роль Оператора. Введите ответ и при необходимости приложите файл. Для отдельного вопроса IMBC создайте новый запрос. Написать и ответить можно также с телефона", "kk": "«Сұраулар» бөлімінен диалогты таңдаңыз. Жіберуші ұйымын жасырса, Оператор рөлі көрсетіледі. Жауапты енгізіп, қажет болса файл тіркеңіз. IMBC-ге бөлек сұрақ қою үшін жаңа сұрау жасаңыз. Телефоннан да жазып, жауап бере аласыз", "en": "Open Inquiries and select the conversation. If the sender hid their organization, the conversation identifies them by their Operator role. Enter your reply and attach a file if needed. Start a new inquiry for a separate question to IMBC. Both actions are available on a phone"}'::jsonb,'published','reference',8),
('dd9b3d5e-f7a5-5886-8917-47bb43703918','tasks','{"ru": "Как взять свободную задачу и вернуть её в очередь?", "kk": "Бос тапсырманы қалай алып, кезекке қайтаруға болады?", "en": "How do I claim a task and return it to the queue?"}'::jsonb,'{"ru": "Откройте «Задачи» и отберите неназначенные. Проверьте компанию и тип проверки, затем выберите «Взять в работу». Если работу продолжит другой специалист, верните задачу в очередь. Для назначения конкретному исполнителю обратитесь к Администратору IMBC", "kk": "«Тапсырмалар» бөлімінен тағайындалмаған тапсырмаларды іріктеңіз. Компания мен тексеру түрін қарап, тапсырманы жұмысқа алыңыз. Басқа маман жалғастыратын болса, оны кезекке қайтарыңыз. Белгілі бір орындаушыны тағайындау үшін IMBC әкімшісіне жазыңыз", "en": "In Tasks, filter for unassigned work. Check the company and review type, then choose Take in progress. If another specialist should take over, return the task to the queue. Contact the IMBC Administrator to assign it to a specific person"}'::jsonb,'published','reference',9),
('cafe421b-0628-55cd-a7f3-a8634521d522','tasks','{"ru": "Как записать обследование площадки?", "kk": "Алаңды тексеру нәтижесін қалай тіркеуге болады?", "en": "How do I record a Site Inspection?"}'::jsonb,'{"ru": "В задаче «Запись обследования площадки» проверьте площадку, укажите фактическую дату визита, результат и срок действия. При положительном результате приложите подписанный отчёт в PDF. Сохранение обновит сведения о площадке в профиле", "kk": "Алаңды тексеруді тіркеу тапсырмасында алаңды тексеріп, сапардың нақты күнін, нәтижесін және қолданылу мерзімін көрсетіңіз. Оң нәтиже үшін қол қойылған PDF есебін тіркеңіз. Сақтаған соң профильдегі алаң туралы деректер жаңарады", "en": "In the Site Inspection task, verify the site and record the actual visit date, result and validity period. A positive result requires a signed PDF report. Save the inspection to update the site information in Company Profile"}'::jsonb,'published','reference',10),
('76d92db8-dab8-5c74-be9d-2acab541b1c1','access','{"ru": "Как связать учётную запись с организацией?", "kk": "Тіркелгіні ұйыммен қалай байланыстыруға болады?", "en": "How do I link an account to an organization?"}'::jsonb,'{"ru": "В «Пользователи → Организации» добавьте организацию и выберите тип. Флаг «Основной оператор» относится только к Операторам. Нажмите «Пригласить пользователя» и проверьте выбранную организацию перед отправкой. При редактировании записи используйте тот же поиск по организациям", "kk": "Пайдаланушылар бөлімінің ұйымдар қойындысында ұйым қосып, түрін таңдаңыз. Негізгі оператор белгісі тек Операторларға арналған. Пайдаланушыны шақырып, жіберер алдында таңдалған ұйымды тексеріңіз. Тіркелгіні өңдегенде де ұйымды іздеу арқылы таңдаңыз", "en": "Under Users, open Organizations, add the organization and choose its type. The main operator flag applies only to Operators. Choose Invite user and check the selected organization before sending. Use the same organization search when editing an account"}'::jsonb,'published','reference',11),
('5b7aa39b-2b3c-520e-810e-dce7c8825cd7','documents','{"ru": "Как обновить справку или новости?", "kk": "Анықтама мен жаңалықтарды қалай жаңартуға болады?", "en": "How do I update help or news?"}'::jsonb,'{"ru": "В «Центре справки» выберите роли, заполните заголовок и текст для трёх языков и опубликуйте статью. Она сразу появится в справке выбранных ролей. В «Новостях» проверьте источник записи. Автоматическую новость можно исправить или скрыть, а отдельное объявление добавить вручную", "kk": "Анықтама орталығында рөлдерді таңдап, үш тілде тақырып пен мәтінді толтырып, мақаланы жариялаңыз. Мақала бірден таңдалған рөлдердің анықтамасында көрінеді. Жаңалықтарда жазбаның көзін қараңыз. Автоматты жаңалықты түзетуге не жасыруға, ал жеке хабарландыруды қолмен қосуға болады", "en": "In Help Centre, select the roles, enter a title and article text in all three languages, then publish. The article immediately appears in Help for the selected roles. In News, check the source of an entry. Edit or hide an automatic item, or add a manual announcement"}'::jsonb,'published','reference',12);
--> statement-breakpoint
INSERT INTO public.help_article_roles(article_id,role) VALUES
('26691a4e-57b2-5080-93e3-564c594124c9','operator'),
('f12f3dbe-cc94-53e2-8906-4f3135c85d41','operator'),
('f9bac389-f489-55b0-978c-b9f5e1efa64f','observer'),
('84f43739-51bc-53d1-8e2f-d2b5d7487ae3','observer'),
('3ba29056-b096-53b8-abd6-998042e2d97e','director'),
('c756657f-bbd3-5ca3-adb9-635a1867e2ca','manufacturer'),
('1dee8448-5e0b-5f6c-8d6c-9ef141acf248','manufacturer'),
('52218887-3cc7-5b9c-9ff9-f25073f6b421','manufacturer'),
('dd9b3d5e-f7a5-5886-8917-47bb43703918','expert'),
('cafe421b-0628-55cd-a7f3-a8634521d522','expert'),
('76d92db8-dab8-5c74-be9d-2acab541b1c1','administrator'),
('5b7aa39b-2b3c-520e-810e-dce7c8825cd7','administrator');
