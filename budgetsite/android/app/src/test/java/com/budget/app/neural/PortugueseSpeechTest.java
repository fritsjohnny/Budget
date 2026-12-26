package com.budget.app.neural;
import org.junit.Test;
import static org.junit.Assert.*;
public class PortugueseSpeechTest {
  @Test public void expandsFinancialValuesAndDates() {
    assertEquals("Saldo de mil duzentos e trinta e quatro reais e cinquenta e seis centavos em vinte e quatro de dezembro de dois mil e vinte e seis.",
      PortugueseSpeech.normalize("Saldo de R$ 1.234,56 em 24/12/2026."));
    assertEquals("um centavo e um real", PortugueseSpeech.normalize("R$ 0,01 e R$ 1,00"));
  }
  @Test public void preservesInvalidAndUnrelatedText() {
    assertEquals("31/02/2026 e código 123", PortugueseSpeech.normalize("31/02/2026 e código 123"));
  }
}
