/* The NVS half of the journal link. See journal_link.h. */

#ifndef PHILCOINO_JOURNAL_LINK_STORE_H
#define PHILCOINO_JOURNAL_LINK_STORE_H

#include "esp_err.h"
#include "journal_link.h"

esp_err_t journal_link_init(void);                      /* after config_store_init(): NVS is up */
void      journal_link_get(journal_link_t *out);
esp_err_t journal_link_save(const journal_link_t *l);   /* caller has normalised it */

#endif /* PHILCOINO_JOURNAL_LINK_STORE_H */
