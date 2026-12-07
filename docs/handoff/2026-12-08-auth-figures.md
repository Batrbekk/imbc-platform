# Показатели IMBC на экранах входа · 08.12.2026

Публичная панель использует статичный срез реальных данных. При следующем подтверждённом импорте сверить показатели и обновить обе копии компонента AuthStats. Страница входа не запрашивает закрытые данные реестра.

| Показатель | Значение | Источник |
| --- | ---: | --- |
| Компании в реестре | 816 | Уникальные организации из импорта книги IMBC_Manufacturers_Database.xlsx. Профили, созданные вручную на тестовом стенде, исключены. |
| Операторы | 3 | [IMBC, «Аналитика и ресурсы»](https://imbc.kz/page/analitika-i-resursy): прогнозные потребности трёх операторов — NCOC, ТШО (TCO), КПО (KPO). |
| Проекты по локализации | 57 | Уникальные записи импорта книги «LC LPS table for Platform.xlsx», все стадии. Созданные вручную проекты исключены. |

Проверка среза (только чтение):

```sql
select count(distinct organization_id) from manufacturer_profile
where source = 'migration' and migrated and migration_flags->>'sourceBatchId' is not null;

select count(*) from lps_entry where migration_key is not null;
```
