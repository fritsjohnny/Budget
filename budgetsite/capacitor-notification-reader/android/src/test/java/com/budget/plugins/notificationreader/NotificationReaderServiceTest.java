package com.budget.plugins.notificationreader;

import org.junit.Test;
import static org.junit.Assert.*;

public class NotificationReaderServiceTest {
  @Test public void acceptsNewAndOldC6Formats() {
    assertTrue(NotificationReaderService.isSupportedCardNotification("com.example.c6", "Compra no crédito aprovada",
      "Compra  aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo"));
    assertTrue(NotificationReaderService.isSupportedCardNotification("com.example.c6", "",
      "Compra no valor de R$ 12,34 em Loja Exemplo foi aprovada dia 24/12/2026 às 10:54"));
    assertFalse(NotificationReaderService.isSupportedCardNotification("com.example.c6", "",
      "Compra recusada no cartão final 1234, de R$ 34,97, em Loja Exemplo"));
    assertFalse(NotificationReaderService.isSupportedCardNotification("com.example.other", "Compra no crédito aprovada",
      "Compra aprovada no cartão final 1234, de R$ 34,97, em Loja Exemplo"));
  }

  @Test public void preservesOtherBanks() {
    assertTrue(NotificationReaderService.isSupportedCardNotification("com.nu.production", "",
      "R$ 12,34 em Loja Exemplo para o cartão"));
    assertTrue(NotificationReaderService.isSupportedCardNotification("com.picpay", "cashback",
      "R$ 12,34 em Loja Exemplo aprovada"));
  }
}
